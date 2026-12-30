import { describe, expect, it } from 'vitest';
import { embeddingGeneration } from '../domain/embedding.js';
import { HYBRID_CANDIDATES } from '../domain/hybrid.js';
import type { NoteSummary, Viewer } from '../domain/note.js';
import type {
  Embedder,
  NoteRepository,
  SearchCursor,
  SearchHit,
  SearchIndex,
  SearchQuery,
  SemanticHit,
  SemanticQuery,
} from '../ports/index.js';
import {
  type HybridCursor,
  type HybridSearchPage,
  type SemanticSearchDeps,
  searchNotesHybrid,
} from './search.js';

const at = new Date('2026-12-19T10:00:00+09:00');
const viewer: Viewer = {
  kind: 'token',
  userId: 'u-viewer',
  tokenId: 't-1',
  scopes: ['notes:read'],
};
const model = { name: 'test-model', revision: '1', dimensions: 3 };
const generation = embeddingGeneration(model).id;

const summary = (id: string, revision = 1): NoteSummary => ({
  id,
  owner: { id: 'u-owner', handle: 'owner', displayName: '持ち主', disabled: false },
  published: true,
  title: `題 ${id}`,
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  revision,
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: at,
  updatedAt: at,
});

const body = '書き出し\n\n## 手順\n\n二重に処理しないよう、印を確かめてから再実行する。';
const heading = { depth: 2, text: '手順', anchor: '手順', offset: body.indexOf('## 手順') };
const chunkRange = (() => {
  const start = body.indexOf('二重に');
  return { start, end: body.length };
})();

/** 全文検索の索引で見つけたノート。本文に探す語（二重）がある */
const lexical = (noteId: string): SearchHit => ({
  noteId,
  revision: 1,
  body,
  headings: [heading],
  attachments: [],
});

/** 意味検索で見つけたノートと、その「手順」の節 */
const near = (noteId: string, revision = 1): SemanticHit => ({
  noteId,
  revision,
  body,
  headings: [heading],
  chunk: { index: 1, anchor: '手順', ...chunkRange },
  similarity: 0.9,
});

const positionOf = (noteId: string): SearchCursor => ({
  titleMatch: false,
  outdated: false,
  updatedAt: at,
  id: noteId,
});

/**
 * 受け取ったものを覚えておく、テスト用の全文検索・意味検索の索引と埋め込みとノートの保存。fulltext は全文検索の並び（after と limit で
 * 切る）、semantic は意味検索の並び（limit で切る）、listed はいま読む人に並べるノートの見出し。failure で意味検索の失敗を選ぶ
 */
function setup({
  fulltext = [] as SearchHit[],
  semantic = [] as SemanticHit[],
  listed = [] as NoteSummary[],
  built = true,
  failure = null as 'embed' | 'search' | null,
  configured = true,
  bookmarked = [] as string[],
  attachmentsFail = false,
} = {}) {
  const queries: SearchQuery[] = [];
  const semanticQueries: SemanticQuery[] = [];
  const embedded: string[][] = [];
  const reads = { count: 0 };
  const unused = async (): Promise<never> => {
    throw new Error('この操作では使わない');
  };
  const search: SearchIndex = {
    upsert: unused,
    remove: unused,
    upsertAttachment: unused,
    removeAttachment: unused,
    search: async (query) => {
      queries.push(query);
      if (attachmentsFail && query.target === 'withAttachments') {
        throw new Error('添付ファイルの文字を読めない');
      }
      const from =
        query.after === undefined
          ? 0
          : fulltext.findIndex((hit) => hit.noteId === query.after?.id) + 1;
      const hits = fulltext.slice(from, from + query.limit);
      const last = hits.at(-1);
      return {
        hits,
        next: from + query.limit < fulltext.length && last ? positionOf(last.noteId) : null,
      };
    },
  };
  const embedder: Embedder = {
    model,
    embed: async (inputs) => {
      embedded.push(inputs);
      if (failure === 'embed') throw new Error('推論サーバーが止まっている');
      return inputs.map(() => [1, 0, 0]);
    },
  };
  const semanticSearch: SemanticSearchDeps = {
    embedder,
    minSimilarity: 0.82,
    index: {
      generationBuiltAt: async () => (built ? at : null),
      search: async (query) => {
        semanticQueries.push(query);
        if (failure === 'search') throw new Error('意味検索の索引が読めない');
        return semantic
          .filter(
            (hit) =>
              query.supportsAnswer?.(
                'attachment' in hit
                  ? hit.attachment.text
                  : hit.body.slice(hit.chunk.start, hit.chunk.end),
              ) ?? true,
          )
          .slice(0, query.limit);
      },
    },
  };
  const notes = {
    findSummaries: async (ids: string[]) => listed.filter((s) => ids.includes(s.id)),
    listOwnDraftsAfter: async () => [],
    listPublicAfter: async () => [],
    findPublishedBodies: async () => [],
  } as unknown as NoteRepository;
  const deps = {
    notes,
    search,
    bookmarks: { noteIdsOf: async () => bookmarked },
    semanticSearch: async () => {
      reads.count++;
      return configured ? semanticSearch : undefined;
    },
  };
  const run = (
    q: string,
    over: Partial<Omit<Parameters<typeof searchNotesHybrid>[2], 'q' | 'terms'>> = {},
  ) =>
    searchNotesHybrid(deps, viewer, {
      q,
      terms: q.split(' '),
      target: 'any',
      limit: 20,
      ...over,
    });
  return { run, queries, semanticQueries, embedded, reads };
}

/** 結果のあるページ */
function found(page: HybridSearchPage) {
  if (page.status !== 'found') throw new Error(`結果のページでない: ${page.status}`);
  return page;
}

const idsOf = (page: HybridSearchPage) => found(page).results.map((r) => r.note.id);

describe('searchNotesHybrid', () => {
  it.each([
    [
      '作家はいつ生まれた？',
      '港町の生まれ。３人兄弟の次男。',
      '作家（1889年3月1日 - 1962年8月1日）',
    ],
    ['人数の最小値は？', '最大は10人。', '下限は2人。'],
    ['人数の最大値は？', '最小は2人。', '上限は10人。'],
  ])(
    '%s に答えない節をページに含めず、答えがないときは検索成功で0件にする',
    async (q, weak, answer) => {
      const section = (noteId: string, text: string): SemanticHit => ({
        noteId,
        revision: 1,
        similarity: 0.9,
        body: `${text}\n\n${answer}`,
        headings: [],
        chunk: { index: 0, anchor: null, start: 0, end: text.length },
      });
      const a = section('a', weak);
      const listed = [summary('a'), summary('b'), summary('c')];
      const none = setup({ semantic: [a], listed });
      expect(await none.run(q)).toMatchObject({
        results: [],
        next: null,
        semanticSearch: { status: 'searched' },
      });
      const { run } = setup({ semantic: [a, section('b', answer), section('c', answer)], listed });
      const first = found(await run(q, { limit: 1 }));
      expect(idsOf(first)).toEqual(['b']);
      if (!first.next) throw new Error('続きがない');
      const second = found(await run(q, { limit: 1, at: first.next }));
      expect(idsOf(second)).toEqual(['c']);
      expect(second.next).toBeNull();
    },
  );

  it('全文だけ・意味だけ・両方で見つけたノートを、RRF の順で 1 つの結果に並べ、見つけた経路を添える', async () => {
    const { run } = setup({
      fulltext: [lexical('a'), lexical('b')],
      semantic: [near('b'), near('c')],
      listed: [summary('a'), summary('b'), summary('c')],
    });
    const page = found(await run('二重'));
    expect(page.results.map((r) => [r.note.id, r.foundBy])).toEqual([
      ['b', 'both'],
      ['a', 'fulltext'],
      ['c', 'semantic'],
    ]);
    expect(page.semanticSearch).toEqual({ status: 'searched' });
    // 両方で見つけたノートは、文字の一致から根拠を作る
    expect(page.results[0]).toMatchObject({ matchedIn: 'body', coverage: 'section' });
    // 意味だけで見つけたノートは、意味が近い節から根拠を作る（語の一致は作らない）
    expect(page.results[2]).toMatchObject({
      matchedIn: 'semantic',
      coverage: 'semantic',
      excerpt: '二重に処理しないよう、印を確かめてから再実行する。',
      heading,
      revision: 1,
    });
  });

  it.each([
    [12, 28, 39, 6],
    [28, 12, 39, 6],
    [30, 50, 39, 39],
  ])('同点の A(%i, %i) と B(%i, %i) を全文順位の順に返す', async (fa, sa, fb, sb) => {
    const fulltext = Array.from({ length: HYBRID_CANDIDATES }, (_, i) => lexical(`f${i}`));
    const semantic = Array.from({ length: HYBRID_CANDIDATES }, (_, i) => near(`s${i}`));
    fulltext[fa - 1] = lexical('A');
    fulltext[fb - 1] = lexical('B');
    semantic[sa - 1] = near('A');
    semantic[sb - 1] = near('B');
    const listed = [...new Set([...fulltext, ...semantic].map((hit) => hit.noteId))].map((id) =>
      summary(id),
    );
    const { run } = setup({ fulltext, semantic, listed });
    expect(idsOf(await run('二重', { limit: 2 }))).toEqual(['A', 'B']);
  });

  it('AI 生成を除くとき、索引の印が古くても、いまの公開中の版が AI 生成のノートはどちらの経路でも返さない', async () => {
    const ai = { aiGenerated: true };
    const { run } = setup({
      fulltext: [lexical('a'), lexical('b')],
      semantic: [near('c'), near('d')],
      listed: [{ ...summary('a'), ...ai }, summary('b'), { ...summary('c'), ...ai }, summary('d')],
    });
    expect(idsOf(await run('二重', { excludeAiGenerated: true })).toSorted()).toEqual(['b', 'd']);
    expect(idsOf(await run('二重'))).toHaveLength(4);
  });

  it('全文と意味の両方の経路に同じ絞り込みを渡し、全文は識別子全体で照合し、意味は言葉の識別子を含む節だけから、設定した類似度の下限以上で探す', async () => {
    const { run, queries, semanticQueries, embedded } = setup({ bookmarked: ['a', 'b'] });
    await run('ERR_42 二重に処理したくない', {
      ownerHandle: 'owner',
      tag: 'ＣＳＶ',
      updatedSince: at,
      scope: 'bookmarks',
    });
    const filter = {
      readableBy: 'u-viewer',
      ownerHandle: 'owner',
      tag: 'csv',
      updatedSince: at,
      noteIds: ['a', 'b'],
    };
    expect(queries).toEqual([
      {
        ...filter,
        terms: ['ERR_42', '二重に処理したくない'],
        target: 'any',
        sort: 'relevance',
        wholeIdentifiers: true,
        limit: HYBRID_CANDIDATES,
      },
    ]);
    expect(embedded).toEqual([['検索クエリ: ERR_42 二重に処理したくない']]);
    expect(semanticQueries).toEqual([
      {
        ...filter,
        generation,
        vector: [1, 0, 0],
        minSimilarity: 0.82,
        identifiers: ['ERR_42'],
        times: [],
        withAttachments: false,
        limit: HYBRID_CANDIDATES,
      },
    ]);
  });

  it('target が withAttachments なら、どちらの経路も添付ファイルを含めて探し、意味が近い節が添付ファイルにあればそのファイルを根拠にする', async () => {
    const { run, queries, semanticQueries } = setup({
      semantic: [
        {
          noteId: 'a',
          revision: 1,
          attachment: {
            attachmentId: 'f-1',
            filename: '手順書.docx',
            text: '# 再実行\n印を確かめる',
          },
          similarity: 0.9,
        },
      ],
      listed: [summary('a')],
    });
    const page = found(await run('二重', { target: 'withAttachments' }));
    expect(queries).toMatchObject([{ target: 'withAttachments' }]);
    expect(semanticQueries).toMatchObject([{ withAttachments: true }]);
    expect(page.attachmentSearch).toEqual({ status: 'searched' });
    expect(page.results).toEqual([
      {
        note: summary('a'),
        revision: 1,
        foundBy: 'semantic',
        matchedIn: 'semantic',
        coverage: 'semantic',
        attachments: [
          { attachmentId: 'f-1', filename: '手順書.docx', excerpt: '再実行 印を確かめる' },
        ],
      },
    ]);
  });

  it('古いとしたノートは、意味検索で少し近いだけなら、いまのノートの後ろにする。はっきり近ければ先のまま', async () => {
    const old = { ...summary('old'), status: 'outdated' as const };
    const others = ['a', 'b', 'c', 'd'].map((id) => summary(id));
    const near3 = setup({
      semantic: [near('old'), near('a'), near('b')],
      listed: [old, ...others],
    });
    expect(idsOf(found(await near3.run('二重')))).toEqual(['a', 'b', 'old']);
    const near5 = setup({
      semantic: [near('old'), ...others.map(({ id }) => near(id))],
      listed: [old, ...others],
    });
    expect(idsOf(found(await near5.run('二重')))).toEqual(['a', 'b', 'c', 'old', 'd']);
  });

  it('全文検索が添付ファイルを含めて探せなければ、題と本文だけで探した候補を意味検索と統合し、失敗を添える', async () => {
    const { run } = setup({
      fulltext: [lexical('a')],
      semantic: [near('b')],
      listed: [summary('a'), summary('b')],
      attachmentsFail: true,
    });
    const page = found(await run('二重', { target: 'withAttachments' }));
    expect(page.attachmentSearch).toMatchObject({ status: 'failed' });
    expect(idsOf(page)).toEqual(['a', 'b']);
  });

  it('日付・期間は識別子と分けて意味検索に渡す。終わりの追記日は条件にせず、埋め込む言葉と全文検索の言葉には残す', async () => {
    const { run, queries, semanticQueries, embedded } = setup();
    const q = '2024年の ERR_42 の復旧（2019年 4 月追記）';
    await run(q);
    expect(semanticQueries).toMatchObject([
      { identifiers: ['ERR_42'], times: [{ unit: 'year', values: [2024] }] },
    ]);
    expect(embedded).toEqual([[`検索クエリ: ${q}`]]);
    expect(queries).toMatchObject([{ terms: q.split(' '), wholeIdentifiers: true }]);
  });

  it('言葉が識別子だけなら意味検索の設定も読まず、識別子全体で照合する全文検索だけで返す', async () => {
    const { run, queries, semanticQueries, embedded, reads } = setup({
      fulltext: [lexical('a')],
      listed: [summary('a')],
    });
    const page = found(await run('ERR_42 v1.2'));
    expect(reads.count).toBe(0);
    expect(page.semanticSearch).toEqual({ status: 'skipped' });
    expect(page.results.map((r) => [r.note.id, r.foundBy])).toEqual([['a', 'fulltext']]);
    expect(embedded).toEqual([]);
    expect(semanticQueries).toEqual([]);
    expect(queries).toMatchObject([
      { terms: ['ERR_42', 'v1.2'], wholeIdentifiers: true, limit: 20 },
    ]);
  });

  it.each([
    ['埋め込みの失敗', { failure: 'embed' as const }, 'embedFailed'],
    ['意味検索の索引の失敗', { failure: 'search' as const }, 'searchFailed'],
    ['世代を作り終えていない', { built: false }, 'notBuilt'],
    ['意味検索の設定がない', { configured: false }, 'notConfigured'],
  ])('%sなら、同じ条件の全文検索だけで返し、理由を添える', async (_, over, reason) => {
    const { run, queries, embedded } = setup({
      fulltext: [lexical('a'), lexical('b'), lexical('c')],
      semantic: [near('x')],
      listed: [summary('a'), summary('b'), summary('c'), summary('x')],
      ...over,
    });
    const page = found(await run('二重', { limit: 2 }));
    expect(page.semanticSearch).toMatchObject({ status: 'unavailable', reason });
    expect(page.results.map((r) => [r.note.id, r.foundBy])).toEqual([
      ['a', 'fulltext'],
      ['b', 'fulltext'],
    ]);
    expect(page.next).toEqual({ kind: 'fulltext', after: positionOf('b') });
    expect(queries.at(-1)).toMatchObject({ wholeIdentifiers: true, limit: 2 });
    if (reason === 'notBuilt') expect(embedded).toEqual([]);
  });

  it('いまは読めないノートと、いまの公開中の版でない節は、順位に使わない', async () => {
    const { run } = setup({
      fulltext: [lexical('a'), lexical('b')],
      // x はいま読めない、y は前の版の節。z が意味の 1 位になり、全文の 1 位の a と同じ得点になる
      semantic: [near('x'), near('y', 1), near('z')],
      listed: [summary('a'), summary('b'), summary('y', 2), summary('z')],
    });
    expect(idsOf(await run('二重'))).toEqual(['a', 'z', 'b']);
  });

  it('統合した並びを limit 件ずつ欠けも重なりもなく返し、読み終えたら全文の上位の外を、統合した並びに出したノートを除いて続ける', async () => {
    const ids = Array.from(
      { length: HYBRID_CANDIDATES + 3 },
      (_, i) => `f${String(i + 1).padStart(2, '0')}`,
    );
    // f51 は全文では上位の外（51 位）だが、意味の候補なので統合した並びに出る
    const { run } = setup({
      fulltext: ids.map(lexical),
      semantic: [near('s1'), near('f51')],
      listed: [...ids, 's1'].map((id) => summary(id)),
    });
    const seen: string[] = [];
    const kinds: string[] = [];
    let cursor: HybridCursor | undefined;
    for (let i = 0; i < 10; i++) {
      const page = found(await run('二重', { limit: 20, ...(cursor && { at: cursor }) }));
      seen.push(...page.results.map((r) => r.note.id));
      if (page.next === null) break;
      kinds.push(page.next.kind);
      cursor = page.next;
    }
    expect(kinds).toEqual(['fused', 'fused', 'rest']);
    expect(seen.toSorted()).toEqual([...ids, 's1'].toSorted());
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('読んだあとで前のページのノートが並びから抜けても（ブックマークを外した）、続きは残りのノートを欠けも重なりもなく返す', async () => {
    const ids = Array.from({ length: 21 }, (_, i) => `f${String(i + 1).padStart(2, '0')}`);
    const fulltext = ids.map(lexical);
    const listed = ids.map((id) => summary(id));
    const { run } = setup({ fulltext, semantic: [near('f03')], listed });
    const first = found(await run('二重'));
    expect(first.results).toHaveLength(20);
    const rest = ids.filter((id) => !idsOf(first).includes(id));
    // 1 ページ目に出したノートを 1 つ、並びから外す
    const removed = idsOf(first)[0] ?? '';
    fulltext.splice(
      fulltext.findIndex((hit) => hit.noteId === removed),
      1,
    );
    listed.splice(
      listed.findIndex((note) => note.id === removed),
      1,
    );
    const next = found(await run('二重', { at: first.next ?? undefined }));
    expect(idsOf(next)).toEqual(rest);
    expect(next.next).toBeNull();
  });

  it('読むたびにそのページのノートが並びから抜けても、続きの位置が持つ出したノートは統合した並びの上限を超えない', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `f${String(i + 1).padStart(3, '0')}`);
    const fulltext = ids.map(lexical);
    const listed = ids.map((id) => summary(id));
    const { run } = setup({ fulltext, semantic: [near('f003')], listed });
    const seen: string[] = [];
    let cursor: HybridCursor | undefined;
    for (let i = 0; i < 20; i++) {
      const page = found(await run('二重', { ...(cursor && { at: cursor }) }));
      seen.push(...idsOf(page));
      if (page.next?.kind !== 'fused') break;
      expect(page.next.shown.length).toBeLessThanOrEqual(2 * HYBRID_CANDIDATES);
      // 読んだページのノートを並びから外す（ブックマークを外した）
      for (const id of idsOf(page)) {
        fulltext.splice(
          fulltext.findIndex((hit) => hit.noteId === id),
          1,
        );
        listed.splice(
          listed.findIndex((note) => note.id === id),
          1,
        );
      }
      cursor = page.next;
    }
    expect(new Set(seen).size).toBe(seen.length);
  });

  /**
   * 読むあいだに並びが変わる検索。全文検索に f01〜f60、意味検索に s01〜s48 と f51〜f60 がこの順で当たるので、初めの候補（経路ごとに 50 件）は
   * f01〜f50 と、s01〜s48・f51・f52 で、f53〜f60 は統合した並びのあとの続きに出る
   */
  function changing() {
    const names = (head: string, from: number, to: number) =>
      Array.from(
        { length: to - from + 1 },
        (_, i) => `${head}${String(from + i).padStart(2, '0')}`,
      );
    const ids = [...names('f', 1, 60), ...names('s', 1, 48)];
    const fulltext = names('f', 1, 60).map(lexical);
    const semantic = [...names('s', 1, 48), ...names('f', 51, 60)].map((id) => near(id));
    const listed = ids.map((id) => summary(id));
    const { run } = setup({ fulltext, semantic, listed });
    const drop = <T>(list: T[], idOf: (item: T) => string, id: string) => {
      const at = list.findIndex((item) => idOf(item) === id);
      if (at !== -1) list.splice(at, 1);
    };
    return {
      ids,
      /** ノートをゴミ箱へ移す */
      trash: (id: string) => {
        drop(fulltext, (hit) => hit.noteId, id);
        drop(semantic, (hit) => hit.noteId, id);
        drop(listed, (note) => note.id, id);
      },
      /** どちらの検索でも先頭に当たるノートを公開する */
      publish: (id: string) => {
        fulltext.unshift(lexical(id));
        semantic.unshift(near(id));
        listed.push(summary(id));
      },
      /** limit 件ずつ最後まで読み、出したノートの ID を返す。1 ページ目を読んだあとに change を呼ぶ */
      readAll: async (limit: number, change: () => void) => {
        const seen: string[] = [];
        let cursor: HybridCursor | null | undefined;
        for (let i = 0; cursor !== null && i < 20; i++) {
          const page = found(await run('二重', { limit, at: cursor }));
          seen.push(...page.results.map((r) => r.note.id));
          cursor = page.next;
          if (i === 0) change();
        }
        return seen.toSorted();
      },
    };
  }

  it('統合した並びを読み終えたあとに、意味検索で出したノートが消えて次の候補が繰り上がっても、続きはまだ出していないノートを飛ばさない', async () => {
    const f = changing();
    expect(await f.readAll(100, () => ['s01', 's02', 's03'].forEach(f.trash))).toEqual(f.ids);
  });

  it('読んだあとに新しいノートが当たり、出したノートが候補から押し出されても、続きで同じノートを重ねて出さない', async () => {
    // 統合した並びを読み終えたあと
    const read = changing();
    expect(await read.readAll(100, () => read.publish('n01'))).toEqual(read.ids);
    // 統合した並びの途中
    const reading = changing();
    expect(await reading.readAll(99, () => reading.publish('n01'))).toEqual(
      [...reading.ids, 'n01'].toSorted(),
    );
  });

  it('統合した並びのあとの続きは、意味検索を使えなくなっても、全文検索の続きを読む', async () => {
    const { run, embedded } = setup({
      fulltext: ['a', 'b', 'c'].map(lexical),
      listed: ['a', 'b', 'c'].map((id) => summary(id)),
      failure: 'embed',
    });
    const at: HybridCursor = { kind: 'rest', shown: ['b'], after: positionOf('a') };
    const page = found(await run('二重', { at }));
    expect(page.results.map((r) => [r.note.id, r.foundBy])).toEqual([['c', 'fulltext']]);
    expect(page.semanticSearch).toEqual({ status: 'searched' });
    expect(embedded).toEqual([]);
  });

  it('続きの位置の世代が違うか、続きを読むときに意味検索を使えなければ、並びが変わったとして先頭から読ませる', async () => {
    const page: HybridCursor = { kind: 'fused', generation, shown: ['a'] };
    expect(await setup().run('二重', { at: { ...page, generation: 'other' } })).toEqual({
      status: 'rankingChanged',
    });
    expect(await setup({ failure: 'embed' }).run('二重', { at: page })).toEqual({
      status: 'rankingChanged',
    });
    expect(await setup({ configured: false }).run('二重', { at: page })).toEqual({
      status: 'rankingChanged',
    });
  });

  it('全文検索だけで並べた続きは、意味検索を使わずに全文検索の続きを読む', async () => {
    const { run, embedded } = setup({
      fulltext: [lexical('a'), lexical('b')],
      listed: [summary('a'), summary('b')],
    });
    const page = found(await run('二重', { at: { kind: 'fulltext', after: positionOf('a') } }));
    expect(page.results.map((r) => r.note.id)).toEqual(['b']);
    expect(page.semanticSearch).toEqual({ status: 'unavailable', reason: 'continued' });
    expect(embedded).toEqual([]);
  });
});
