import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { semanticSearchFromEnv, TeiConnector } from '../../packages/adapters/src/embedding/tei.ts';
import { MemoryNoteRepository } from '../../packages/adapters/src/notes/memory.ts';
import { MemorySearchIndex } from '../../packages/adapters/src/search/memory.ts';
import { MemorySemanticIndex } from '../../packages/adapters/src/search/semantic-memory.ts';
import { MemoryUserRepository } from '../../packages/adapters/src/users/memory.ts';
import { searchTerms } from '../../packages/contract/src/index.ts';
import { HYBRID_CANDIDATES, RRF_K } from '../../packages/core/src/domain/hybrid.ts';
import type { SearchIndex, SemanticIndex } from '../../packages/core/src/ports/index.ts';
import { embedPendingNotes } from '../../packages/core/src/usecases/embeddings.ts';
import { reindexNote, searchNotesHybrid } from '../../packages/core/src/usecases/search.ts';
import { cachedEmbedder } from './cache.mts';
import { readDataset, writeRun } from './run.mts';

const [input, output, backend, method, option, extra] = process.argv.slice(2);
if (
  !input ||
  !output ||
  extra !== undefined ||
  (option !== undefined && (method !== 'hybrid' || option !== '--candidates')) ||
  (backend !== 'memory' && backend !== 'postgres') ||
  (method !== 'fulltext' && method !== 'hybrid')
) {
  throw new Error('search.mts INPUT OUTPUT memory|postgres fulltext|hybrid [--candidates]');
}
const data = readDataset(input);
const users = new MemoryUserRepository();
const ownerId = users.insert({ handle: 'benchmark' });
const notes = new MemoryNoteRepository(users);
const settings: Record<string, string | number> = {
  dictionary: 'none',
  order: 'fixed-time/input-order-uuid',
  target: 'any',
};

async function indexNotes(search: SearchIndex) {
  const ids = new Map<string, string>();
  const at = new Date('2026-01-01T00:00:00Z');
  const empty = async () => null;
  const attachments = { findById: empty, findContent: empty, findText: empty };
  for (const [i, doc] of data.documents.entries()) {
    // 更新日時が同じときは UUID の降順になる。両方の索引で同じ文書が先に来るようにする。
    const id = `00000000-0000-7000-8000-${(i + 1).toString(16).padStart(12, '0')}`;
    ids.set(id, doc.id);
    await notes.create({
      id,
      ownerId,
      authorType: 'human',
      title: doc.title,
      body: doc.text,
      tags: [],
      emoji: null,
      aiGenerated: false,
      visibility: 'public',
      at,
      history: { kind: 'empty' },
      events: [],
      idempotency: null,
    });
    await notes.publish(id, () => ({
      kind: 'publish',
      publication: {
        revision: {
          id,
          number: 1,
          authorId: ownerId,
          authorType: 'human',
          tokenId: null,
          startedAt: at,
          endedAt: at,
          charsAdded: doc.text.length,
          charsRemoved: 0,
          trigger: 'publish',
        },
        renderedHtml: '',
        excerpt: '',
        links: [],
        mentions: [],
        headings: [],
        feedWorthy: false,
        share: null,
        access: null,
        clearOutdated: false,
        at,
        lastFeedAt: null,
        events: [],
      },
    }));
    await reindexNote({ notes, search, attachments }, id);
  }
  return ids;
}

// 進捗は標準エラーに出し、比較する結果には実行環境に依存する所要時間を含めない。
function progress(label: string, count: number) {
  const start = Date.now();
  let last = start;
  return (n: number) => {
    const now = Date.now();
    if (n !== count && now - last < 30000) return;
    last = now;
    const seconds = (now - start) / 1000;
    console.error(
      `${label} ${n}/${count}、経過 ${Math.round(seconds)} 秒、残り約 ${Math.ceil((seconds * (count - n)) / n)} 秒`,
    );
  };
}

let cache: ReturnType<typeof cachedEmbedder> | undefined;

async function buildSemantic(index: SemanticIndex, env: NodeJS.ProcessEnv) {
  const server = semanticSearchFromEnv({
    EMBEDDING_URL: env.VERIFY_EMBEDDING_URL,
    EMBEDDING_MODEL: env.VERIFY_EMBEDDING_MODEL,
    EMBEDDING_MODEL_REVISION: env.VERIFY_EMBEDDING_MODEL_REVISION,
    EMBEDDING_MIN_SIMILARITY: env.VERIFY_EMBEDDING_MIN_SIMILARITY,
  });
  if (!server) throw new Error('hybrid には VERIFY_EMBEDDING_URL が必要です');
  const { EMBEDDING_DIMENSIONS } = await import('../../packages/db/src/schema.ts');
  // 公開データを CPU で索引化すると長い節が本番の 30 秒を超えるため、検証時だけ 3 分待つ。
  const connector = new TeiConnector(EMBEDDING_DIMENSIONS, 180_000);
  await connector.check(server);
  const dir = env.VERIFY_EMBEDDING_CACHE || '.verify/benchmark';
  mkdirSync(dir, { recursive: true });
  const embedder = cachedEmbedder(connector.connect(server), join(dir, 'vectors.sqlite'));
  cache = embedder;
  const { model, revision, minSimilarity } = server;
  Object.assign(settings, {
    model,
    revision,
    minSimilarity,
    dimensions: EMBEDDING_DIMENSIONS,
    rrfK: RRF_K,
    candidates: HYBRID_CANDIDATES,
  });
  const report = progress('索引', data.documents.length);
  let total = 0;
  while (total < data.documents.length) {
    const run = await embedPendingNotes({
      notes,
      semantic: index,
      embedder,
      clock: { now: () => new Date() },
    });
    if (run.failed.length || !run.embedded)
      throw new Error(`埋め込みに失敗しました (${total}/${data.documents.length})`);
    total += run.embedded;
    report(total);
    if (total === data.documents.length && run.state !== 'ready')
      throw new Error('意味検索の索引が未完成です');
  }
  return { index, embedder, minSimilarity };
}

async function rank(search: SearchIndex, index: SemanticIndex) {
  const ids = await indexNotes(search);
  const semantic = method === 'hybrid' ? await buildSemantic(index, process.env) : undefined;
  const deps = {
    notes,
    search,
    bookmarks: { noteIdsOf: async () => [] },
    semanticSearch: async () => semantic,
  };
  const rankings = new Map<string, string[]>();
  const report = progress('検索', data.queries.length);
  for (const { id, text } of data.queries) {
    const page = await searchNotesHybrid(
      deps,
      { kind: 'session', userId: ownerId, role: 'member' },
      { q: text, terms: searchTerms(text, 'hybrid'), target: 'any', limit: option ? 20 : 3 },
    );
    if (page.status !== 'found') throw new Error(id);
    const state = page.semanticSearch;
    if (semantic && state.status === 'unavailable')
      throw new Error(`${id}: ${state.reason}`, {
        cause: 'error' in state ? state.error : undefined,
      });
    rankings.set(
      id,
      page.results.map(({ note }) => {
        const doc = ids.get(note.id);
        if (!doc) throw new Error(`不明なノート ${note.id}`);
        return doc;
      }),
    );
    report(rankings.size);
  }
  return rankings;
}

async function run() {
  if (backend === 'memory') {
    const search = new MemorySearchIndex(users);
    return rank(search, new MemorySemanticIndex(search));
  }
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('postgres には TEST_DATABASE_URL が必要です');
  const { PostgresSearchIndex } = await import('../../packages/adapters/src/search/postgres.ts');
  const { PostgresSemanticIndex } = await import(
    '../../packages/adapters/src/search/semantic-postgres.ts'
  );
  const { createTestDatabase } = await import('../../packages/db/src/testing.ts');
  const test = await createTestDatabase(url);
  try {
    return await rank(new PostgresSearchIndex(test.db), new PostgresSemanticIndex(test.db));
  } finally {
    await test.drop();
  }
}

const rankings = await run().finally(() => cache?.close());
writeRun(data, output, backend, method, settings, rankings, Boolean(option));
