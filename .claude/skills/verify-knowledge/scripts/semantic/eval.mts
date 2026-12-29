/**
 * おすすめの検索（match=hybrid）を、本物のモデルの TEI で起動した検証のインスタンスで評価する。CI では走らせない。
 * 固定の評価セット（eval-set.json。作った記事と、言い換え・同じ言葉・識別子・正解なしの質問）を公開し、意味検索の索引ができるのを待って、
 * 質問ごとに本物の API（GET /search）を 3 通りで呼ぶ。
 *
 * - 全文のみ: match=all（おすすめの全文検索の経路と同じ語の照合。識別子は識別子全体で一致する）
 * - 全文＋辞書: 全文のみの一覧のあとに、管理者の辞書の最初の言い換えの提案（paraphrases[0]）で同じく探した関連候補を、重ならない分だけ足す
 * - おすすめ: match=hybrid
 *
 * 上位 3 件の正解・新たに見つかった正解と押し出された正解・識別子の先頭正解率・正解なしでの誤表示を数える。あわせて質問ごとに、
 * TEI で検索語を埋め込み、ノートごとに一番近い節の類似度を DB で読み（意味検索の経路と同じ世代と版）、類似度の下限と RRF の定数を
 * 変えたときの並びを、全文のみの並びと合わせて作り直す（識別子のない質問だけ。いまの値で作り直した並びが API のおすすめと同じかも確かめる）。
 * 結果は <出力先>/eval.md と eval.json。トークンとセッションはファイルに書かない。
 *
 *   VERIFY_EMBEDDING_* を付けて verify.sh up したあと、リポジトリのルートで、同じ VERIFY_EMBEDDING_* を付けて（features/semantic-index.md）
 *   apps/worker/node_modules/.bin/tsx .claude/skills/verify-knowledge/scripts/semantic/eval.mts <出力先>
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { embeddingQueryText } from '../../../../../packages/core/src/domain/embedding.js';
import { HYBRID_CANDIDATES, RRF_K } from '../../../../../packages/core/src/domain/hybrid.js';
import { identifiersOf } from '../../../../../packages/core/src/domain/identifier.js';

interface EvalSet {
  notes: { name: string; title: string; markdown: string }[];
  paraphrases: string[][];
  queries: Query[];
}
type Kind = 'paraphrase' | 'keyword' | 'identifier' | 'none';
interface Query {
  q: string;
  kind: Kind;
  /** 正解のノートの name */
  relevant: string[];
  /** 出たらその見出しを根拠にしているはずのノート（name → 見出しの文字） */
  headings?: Record<string, string>;
}
interface Hit {
  key: string;
  foundBy?: string;
  heading: string | null;
}
interface Outcome extends Query {
  fulltext: string[];
  dictionary: { q: string | null; keys: string[] };
  hybrid: { hits: Hit[]; semanticSearch: string };
  /** ノートごとの一番近い節の類似度（識別子を含む質問は null） */
  similarity: Record<string, number> | null;
}

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../../../../..');
const verify = join(here, '../verify.sh');
const [out] = process.argv.slice(2);
if (out === undefined) throw new Error('出力先のフォルダーを渡す');
const tei = process.env.VERIFY_EMBEDDING_URL;
const minSimilarity = Number(process.env.VERIFY_EMBEDDING_MIN_SIMILARITY);
if (!tei || !process.env.VERIFY_EMBEDDING_MIN_SIMILARITY || Number.isNaN(minSimilarity)) {
  throw new Error(
    '本物の TEI で起動した検証のインスタンスで、同じ VERIFY_EMBEDDING_URL と VERIFY_EMBEDDING_MIN_SIMILARITY を付けて走らせる',
  );
}
mkdirSync(out, { recursive: true });

const set: EvalSet = JSON.parse(readFileSync(join(here, 'eval-set.json'), 'utf8'));
const API = `http://localhost:${process.env.VERIFY_API_PORT ?? 18787}/api/v1`;
const PG = `${process.env.VERIFY_PROJECT ?? 'knowledge-verify'}-postgres-1`;
const sh = (args: string[]) => execFileSync(verify, args, { encoding: 'utf8', cwd: repo }).trim();
const sql = (query: string) =>
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      PG,
      'psql',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      '127.0.0.1',
      '-U',
      'knowledge',
      '-d',
      'knowledge',
      '-tA',
    ],
    { input: query, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  ).trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(path: string, init: RequestInit & { token?: string; session?: string } = {}) {
  const { token, session, ...rest } = init;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (session) {
    headers.cookie = `__Host-knowledge-session=${session}`;
    headers['sec-fetch-site'] = 'same-origin';
  }
  const res = await fetch(`${API}${path}`, {
    ...rest,
    headers: { ...headers, ...(rest.headers as object) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${rest.method ?? 'GET'} ${path.split('?')[0]} が ${res.status}`);
  return text === '' ? null : JSON.parse(text);
}

// 1. 記事を公開し、辞書を登録する。同じ出力先で走らせ直したら、前に公開した記事を使う
const idsFile = join(out, 'eval-ids.json');
let ids: Record<string, string>;
if (existsSync(idsFile)) {
  ids = JSON.parse(readFileSync(idsFile, 'utf8'));
} else {
  const writer = sh(['token', 'eval-writer', 'notes:write']);
  ids = {};
  for (const n of set.notes) {
    const created = await call('/notes', {
      method: 'POST',
      token: writer,
      body: JSON.stringify({ title: n.title, markdown: n.markdown, visibility: 'public' }),
    });
    await call(`/notes/${created.id}/publish`, {
      method: 'POST',
      token: writer,
      body: JSON.stringify({ visibility: 'public', publishedRevision: null }),
      headers: { 'if-match': `"${created.version}"` },
    });
    ids[n.name] = created.id;
  }
  // 辞書は管理者（.env.example の ADMIN_EMAILS の alice）のセッションで登録する
  const admin = sh(['login', 'alice']);
  const settings = await call('/admin/settings', { session: admin });
  await call('/admin/settings', {
    method: 'PATCH',
    session: admin,
    body: JSON.stringify({ ...settings, searchParaphrases: set.paraphrases, base: settings }),
  });
  writeFileSync(idsFile, JSON.stringify(ids, null, 2));
}
const keyOf = new Map(Object.entries(ids).map(([key, id]) => [id, key]));
const key = (id: string) => keyOf.get(id) ?? `?${id}`;

// 2. 全文検索の索引と、いまの世代の意味検索の索引に、すべての記事の公開中の版が入るのを待つ（10 分まで）
const idList = Object.values(ids)
  .map((id) => `'${id}'`)
  .join(',');
let generation = '';
for (let i = 0; ; i++) {
  const [pending, built, embedded] = sql(`
    select (select count(*) from search_embedding_pending),
      (select string_agg(generation, ',') from search_embedding_generations where built_at is not null),
      (select count(distinct c.note_id) from search_embedding_chunks c
        join search_documents d on d.note_id = c.note_id and d.revision = c.revision
        join search_embedding_generations g on g.generation = c.generation and g.built_at is not null
        where c.note_id in (${idList}))`).split('|');
  if (pending === '0' && built && Number(embedded) === set.notes.length) {
    generation = built;
    break;
  }
  if (i >= 60)
    throw new Error(`索引ができない（予約 ${pending}、世代 ${built}、節のある記事 ${embedded}）`);
  await sleep(10_000);
}
const chunkCount = Number(
  sql(`select count(*) from search_embedding_chunks where note_id in (${idList})`),
);

// 3. 質問ごとに 3 通りで探し、類似度を読む
const reader = sh(['token', 'eval-reader', 'notes:read']);
const search = (params: Record<string, string>) =>
  call(`/search?${new URLSearchParams(params)}`, { token: reader });

async function similarities(q: string): Promise<Record<string, number>> {
  const res = await fetch(`${tei.replace(/\/+$/, '')}/embed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ inputs: [embeddingQueryText(q)], normalize: true, truncate: true }),
  });
  const [vector] = (await res.json()) as number[][];
  const rows = sql(`
    select c.note_id, max(1 - (c.embedding <=> '[${vector.join(',')}]'::vector))
    from search_embedding_chunks c
    join search_documents d on d.note_id = c.note_id and d.revision = c.revision
    where c.generation = '${generation}' and c.note_id in (${idList})
    group by c.note_id`);
  return Object.fromEntries(
    rows.split('\n').map((line) => {
      const [id, sim] = line.split('|');
      return [key(id), Number(sim)];
    }),
  );
}

const outcomes: Outcome[] = [];
for (const query of set.queries) {
  const all = await search({ q: query.q, match: 'all', limit: String(HYBRID_CANDIDATES) });
  const fulltext: string[] = all.results.map((r: { id: string }) => key(r.id));
  const paraphrase: string | null = all.paraphrases[0]?.q ?? null;
  const related =
    paraphrase === null
      ? []
      : (await search({ q: paraphrase, match: 'all', limit: String(HYBRID_CANDIDATES) })).results
          .map((r: { id: string }) => key(r.id))
          .filter((k: string) => !fulltext.includes(k));
  const hybrid = await search({ q: query.q, match: 'hybrid', limit: '20' });
  outcomes.push({
    ...query,
    fulltext,
    dictionary: { q: paraphrase, keys: [...fulltext, ...related] },
    hybrid: {
      semanticSearch: hybrid.semanticSearch,
      hits: hybrid.results.map(
        (r: { id: string; foundBy?: string; heading?: { text: string } }) => ({
          key: key(r.id),
          foundBy: r.foundBy,
          heading: r.heading?.text ?? null,
        }),
      ),
    },
    similarity: identifiersOf(query.q).length === 0 ? await similarities(query.q) : null,
  });
}

// 4. 数える
const top = (keys: string[], n = 3) => keys.slice(0, n);
const hits3 = (o: Outcome, keys: string[]) => top(keys).filter((k) => o.relevant.includes(k));
const modes = {
  全文のみ: (o: Outcome) => o.fulltext,
  '全文＋辞書': (o: Outcome) => o.dictionary.keys,
  おすすめ: (o: Outcome) => o.hybrid.hits.map((h) => h.key),
};
type Mode = keyof typeof modes;
const of = (kind: Kind) => outcomes.filter((o) => o.kind === kind);
const count = (kind: Kind, f: (o: Outcome) => boolean) => of(kind).filter(f).length;

function summary(mode: Mode) {
  const list = modes[mode];
  const answered = (kind: Kind) => count(kind, (o) => hits3(o, list(o)).length > 0);
  return {
    paraphrase: answered('paraphrase'),
    keyword: answered('keyword'),
    keywordTop1: count('keyword', (o) => o.relevant.includes(list(o)[0] ?? '')),
    identifierTop1: count('identifier', (o) => o.relevant.includes(list(o)[0] ?? '')),
    identifierWrong: of('identifier').reduce(
      (n, o) => n + list(o).filter((k) => !o.relevant.includes(k)).length,
      0,
    ),
    noneShown: count('none', (o) => list(o).length > 0),
    noneResults: of('none').reduce((n, o) => n + top(list(o), 20).length, 0),
  };
}

/** おすすめが、比べる一覧に対して上位 3 件で新たに見つけた正解と、押し出した正解 */
function gains(base: Mode) {
  const found: string[] = [];
  const lost: string[] = [];
  for (const o of outcomes) {
    const before = hits3(o, modes[base](o));
    const after = hits3(o, modes.おすすめ(o));
    for (const k of after) if (!before.includes(k)) found.push(`${o.q} → ${k}`);
    for (const k of before) if (!after.includes(k)) lost.push(`${o.q} → ${k}`);
  }
  return { found, lost };
}

// 5. 類似度の下限と RRF の定数を変えた並びを作り直す（識別子のない質問だけ。API と同じく、下限以上の節を近い順に、同じ近さならノートの ID 順に、
// 経路ごとに HYBRID_CANDIDATES 件まで取り、RRF の和の大きい順、同点は全文の順位・意味の順位・ノートの ID の順）
function simulate(o: Outcome, min: number, k: number): string[] {
  const sims = o.similarity ?? {};
  const semantic = Object.entries(sims)
    .filter(([, s]) => s >= min)
    .sort(([a, x], [b, y]) => y - x || (ids[a] < ids[b] ? -1 : 1))
    .slice(0, HYBRID_CANDIDATES)
    .map(([key]) => key);
  const fulltext = o.fulltext.slice(0, HYBRID_CANDIDATES);
  const rank = (list: string[], key: string) => {
    const i = list.indexOf(key);
    return i === -1 ? null : i + 1;
  };
  // 同点を丸め誤差で API との不一致に数えないよう、全順位の分母を掛けて整数で比べる。
  let unit = 1n;
  for (let r = 1; r <= HYBRID_CANDIDATES; r++) unit *= BigInt(k + r);
  const score = (r: number | null) => (r === null ? 0n : unit / BigInt(k + r));
  const order = (a: number | null, b: number | null) =>
    a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b;
  return [...new Set([...fulltext, ...semantic])]
    .map((key) => ({ key, f: rank(fulltext, key), s: rank(semantic, key) }))
    .sort(
      (a, b) =>
        Number(score(b.f) + score(b.s) - (score(a.f) + score(a.s))) ||
        order(a.f, b.f) ||
        order(a.s, b.s) ||
        (ids[a.key] < ids[b.key] ? -1 : 1),
    )
    .map(({ key }) => key);
}
const simulable = outcomes.filter((o) => o.similarity !== null);
const mismatched = simulable.filter(
  (o) =>
    JSON.stringify(simulate(o, minSimilarity, RRF_K).slice(0, 20)) !==
    JSON.stringify(modes.おすすめ(o)),
);
const sweep = (min: number, k: number) => {
  const list = (o: Outcome) => simulate(o, min, k);
  const sel = (kind: Kind) => simulable.filter((o) => o.kind === kind);
  return {
    paraphrase: sel('paraphrase').filter((o) => hits3(o, list(o)).length > 0).length,
    keywordTop1: sel('keyword').filter((o) => o.relevant.includes(list(o)[0] ?? '')).length,
    lost: simulable.reduce(
      (n, o) => n + hits3(o, o.fulltext).filter((k) => !hits3(o, list(o)).includes(k)).length,
      0,
    ),
    noneShown: sel('none').filter((o) => list(o).length > 0).length,
    noneResults: sel('none').reduce((n, o) => n + top(list(o), 20).length, 0),
  };
};

// 6. 書き出す
const lines: string[] = [];
const p = (s = '') => lines.push(s);
const n = (kind: Kind) => of(kind).length;
p(`## 評価（${new Date().toISOString()}）`);
p();
p(
  `評価セット: 記事 ${set.notes.length} 件（節 ${chunkCount} 個、世代 \`${generation}\`）、質問 ${outcomes.length} 件（言い換え ${n('paraphrase')}・同じ言葉 ${n('keyword')}・識別子 ${n('identifier')}・正解なし ${n('none')}）、辞書 ${set.paraphrases.length} 組。いまの値: 類似度の下限 ${minSimilarity}、RRF_K ${RRF_K}、候補 ${HYBRID_CANDIDATES} 件`,
);
p();
const fallbacks = outcomes.filter((o) => o.hybrid.semanticSearch === 'unavailable');
p(
  `おすすめの semanticSearch: ${['searched', 'skipped', 'unavailable'].map((s) => `${s} ${outcomes.filter((o) => o.hybrid.semanticSearch === s).length}`).join('・')}${fallbacks.length > 0 ? `（unavailable の質問: ${fallbacks.map((o) => o.q).join('、')}）` : ''}`,
);
p();
p(
  '| 一覧 | 言い換えで上位 3 件に正解 | 同じ言葉で上位 3 件に正解 | 同じ言葉で先頭が正解 | 識別子で先頭が正解 | 識別子で正解でないもの | 正解なしで何か出た質問 | 正解なしで出た件数（上位 20） |',
);
p('| - | - | - | - | - | - | - | - |');
for (const mode of Object.keys(modes) as Mode[]) {
  const s = summary(mode);
  p(
    `| ${mode} | ${s.paraphrase}/${n('paraphrase')} | ${s.keyword}/${n('keyword')} | ${s.keywordTop1}/${n('keyword')} | ${s.identifierTop1}/${n('identifier')} | ${s.identifierWrong} | ${s.noneShown}/${n('none')} | ${s.noneResults} |`,
  );
}
p();
for (const base of ['全文のみ', '全文＋辞書'] as const) {
  const { found, lost } = gains(base);
  p(
    `おすすめが ${base} に比べて上位 3 件で新たに見つけた正解 ${found.length} 件、押し出した正解 ${lost.length} 件${lost.length > 0 ? `（${lost.join('、')}）` : ''}`,
  );
  p();
}
const headingChecks = outcomes.flatMap((o) =>
  Object.entries(o.headings ?? {}).map(([k, text]) => {
    const hit = o.hybrid.hits.find((h) => h.key === k);
    return `「${o.q}」の ${k}: ${hit === undefined ? '出ない' : `見出し「${hit.heading}」${hit.heading === text ? '（OK）' : `（NG: ${text} のはず）`}`}`;
  }),
);
if (headingChecks.length > 0) p(`根拠の見出し: ${headingChecks.join('、')}`);
p();
const semanticCounts = simulable.map(
  (o) => Object.values(o.similarity ?? {}).filter((s) => s >= minSimilarity).length,
);
p(
  `経路ごとの候補の数の最大（上限 ${HYBRID_CANDIDATES}）: 全文 ${Math.max(...outcomes.map((o) => o.fulltext.length))} 件、意味 ${Math.max(...semanticCounts)} 件（識別子のない質問、類似度が下限以上のノート）`,
);
p();
p(
  `作り直した並び（識別子のない ${simulable.length} 件）といまの API のおすすめの上位 20 件の食い違い: ${mismatched.length} 件${mismatched.length > 0 ? `（${mismatched.map((o) => o.q).join('、')}）` : ''}`,
);
p();
p('### 類似度の分かれ方（ノートごとに一番近い節）');
p();
p('| 種類 | 質問 | 正解の類似度（意味の順位） | 正解でない一番近いもの |');
p('| - | - | - | - |');
for (const o of simulable) {
  const ranked = Object.entries(o.similarity ?? {}).sort(([, a], [, b]) => b - a);
  const right = ranked
    .map(([k, s], i) => (o.relevant.includes(k) ? `${s.toFixed(3)}（${i + 1}）` : null))
    .filter((x) => x !== null);
  const wrong = ranked.find(([k]) => !o.relevant.includes(k));
  p(
    `| ${o.kind} | ${o.q} | ${right.join('、') || '—'} | ${wrong ? `${wrong[1].toFixed(3)} ${wrong[0]}` : '—'} |`,
  );
}
p();
p('### 下限と RRF_K を変えたとき（作り直した並び）');
p();
p(
  '| 類似度の下限 | RRF_K | 言い換えで上位 3 件に正解 | 同じ言葉で先頭が正解 | 全文のみから押し出した正解 | 正解なしで何か出た質問 | 正解なしで出た件数 |',
);
p('| - | - | - | - | - | - | - |');
const sel = (kind: Kind) => simulable.filter((o) => o.kind === kind).length;
for (const min of [0.3, 0.7, 0.75, 0.78, 0.8, 0.81, 0.82, 0.83, 0.84, 0.85, 0.86, 0.88, 0.9]) {
  for (const k of [10, 60]) {
    const s = sweep(min, k);
    p(
      `| ${min} | ${k} | ${s.paraphrase}/${sel('paraphrase')} | ${s.keywordTop1}/${sel('keyword')} | ${s.lost} | ${s.noneShown}/${sel('none')} | ${s.noneResults} |`,
    );
  }
}
p();
p('<details><summary>質問ごとの上位 3 件</summary>');
p();
p('| 種類 | 質問 | 正解 | 全文のみ | 全文＋辞書（言い換え） | おすすめ（見つけた経路） |');
p('| - | - | - | - | - | - |');
for (const o of outcomes) {
  p(
    `| ${o.kind} | ${o.q} | ${o.relevant.join(' ') || '—'} | ${top(o.fulltext).join(' ') || '—'} | ${top(o.dictionary.keys).join(' ') || '—'}${o.dictionary.q ? `（${o.dictionary.q}）` : ''} | ${
      o.hybrid.hits
        .slice(0, 3)
        .map((h) => `${h.key}（${h.foundBy}）`)
        .join(' ') || '—'
    } |`,
  );
}
p();
p('</details>');
writeFileSync(join(out, 'eval.md'), `${lines.join('\n')}\n`);
writeFileSync(
  join(out, 'eval.json'),
  JSON.stringify({ generation, chunkCount, outcomes }, null, 1),
);
console.log(lines.join('\n'));
