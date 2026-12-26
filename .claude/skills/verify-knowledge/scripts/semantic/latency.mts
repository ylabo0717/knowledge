/**
 * おすすめの検索（match=hybrid）とすべての語（match=all）の、検索全体の時間（GET /search の要求から応答の本文を読み終えるまで）を測る。
 * CI では走らせない。eval.mts で評価セットを公開した検証のインスタンスで、評価セットの質問を順に送る。
 * 一致のしかたと同時に送る数の組を、回（round）ごとに入れ替えて交互に測り（暖まり方や混み具合をどちらにも同じくする）、回ごとの p50・p95 の
 * 中央値と幅、失敗の数、おすすめが全文検索だけに切り替えた（semanticSearch: unavailable）割合を書く。あわせて TEI に検索語を 1 つずつ
 * 送ったときの時間（TEI の応答の x-inference-time）を測る。
 * --chunks <数> を付けると、評価セットの記事に、乱数のベクトルの節をその数だけ足してから測り、終わったら消す（意味検索の全件比較の時間が
 * 節の数でどう伸びるかを見る。乱数のベクトルは下限に届かないので、結果は変わらない）。検索語と本文はログにもファイルにも書かない。
 *
 *   リポジトリのルートで、verify.sh up と同じ VERIFY_EMBEDDING_* を付けて（features/semantic-index.md）
 *   apps/worker/node_modules/.bin/tsx .claude/skills/verify-knowledge/scripts/semantic/latency.mts <出力先> [--chunks <数>] [--rounds 5] [--per-round 40] [--concurrency 1,4]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { embeddingQueryText } from '../../../../../packages/core/src/domain/embedding.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../../../../..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    chunks: { type: 'string', default: '0' },
    rounds: { type: 'string', default: '5' },
    'per-round': { type: 'string', default: '40' },
    concurrency: { type: 'string', default: '1,4' },
  },
});
const [out] = positionals;
if (out === undefined) throw new Error('出力先のフォルダーを渡す');
const tei = process.env.VERIFY_EMBEDDING_URL;
if (!tei)
  throw new Error(
    '本物の TEI で起動した検証のインスタンスで、同じ VERIFY_EMBEDDING_URL を付けて走らせる',
  );
mkdirSync(out, { recursive: true });
const extraChunks = Number(values.chunks);
const rounds = Number(values.rounds);
const perRound = Number(values['per-round']);
const concurrencies = values.concurrency.split(',').map(Number);

const queries: string[] = JSON.parse(readFileSync(join(here, 'eval-set.json'), 'utf8')).queries.map(
  (q: { q: string }) => q.q,
);
const API = `http://localhost:${process.env.VERIFY_API_PORT ?? 18787}/api/v1`;
const PG = `${process.env.VERIFY_PROJECT ?? 'knowledge-verify'}-postgres-1`;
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
    { input: query, encoding: 'utf8' },
  ).trim();
const token = execFileSync(join(here, '../verify.sh'), ['token', 'latency-reader', 'notes:read'], {
  encoding: 'utf8',
  cwd: repo,
}).trim();

const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? Number.NaN;
const median = (xs: number[]) =>
  percentile(
    xs.toSorted((a, b) => a - b),
    0.5,
  );

interface Sample {
  ms: number;
  ok: boolean;
  semanticSearch?: string;
}

/** n 件の検索を concurrency 本ずつ並べて送る。質問は offset から順に */
async function run(match: string, concurrency: number, n: number, offset: number) {
  const samples: Sample[] = [];
  let next = 0;
  const worker = async () => {
    while (next < n) {
      const i = next++;
      const q = queries[(offset + i) % queries.length] ?? '';
      const started = performance.now();
      try {
        const res = await fetch(`${API}/search?${new URLSearchParams({ q, match, limit: '20' })}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const body = await res.json();
        samples.push({
          ms: performance.now() - started,
          ok: res.ok,
          semanticSearch: body.semanticSearch,
        });
      } catch {
        samples.push({ ms: performance.now() - started, ok: false });
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return samples;
}

/** TEI に検索語を 1 つずつ送った時間（全体と、TEI が報告する推論の時間） */
async function teiOnly(n: number) {
  const total: number[] = [];
  const inference: number[] = [];
  for (let i = 0; i < n; i++) {
    const started = performance.now();
    const res = await fetch(`${tei.replace(/\/+$/, '')}/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        inputs: [embeddingQueryText(queries[i % queries.length] ?? '')],
        normalize: true,
        truncate: true,
      }),
    });
    await res.json();
    total.push(performance.now() - started);
    inference.push(Number(res.headers.get('x-inference-time')));
  }
  return { total, inference };
}

const generation = sql(
  'select generation from search_embedding_generations where built_at is not null',
);
if (extraChunks > 0) {
  // 評価セットの記事の節に、乱数のベクトルの節を足す（同じ世代・同じ版。番号は 1000 から）
  sql(`
    insert into search_embedding_chunks (note_id, generation, idx, revision, anchor, start, "end", embedding)
    select d.note_id, '${generation}', 1000 + g.i, d.revision, null, 0, 1, v.embedding
    from generate_series(1, ${extraChunks}) as g(i)
    join (select note_id, revision, row_number() over (order by note_id) - 1 as k from search_documents) d
      on d.k = g.i % (select count(*) from search_documents)
    cross join lateral (
      select array_agg(random() - 0.5 + 0 * x + 0 * g.i)::vector as embedding from generate_series(1, 512) as x
    ) v`);
}
const chunkTotal = Number(
  sql(`select count(*) from search_embedding_chunks where generation = '${generation}'`),
);
const noteTotal = Number(sql('select count(*) from search_documents'));

try {
  // 暖める（測らない）
  await run('hybrid', 1, 10, 0);
  await run('all', 1, 10, 0);
  const configs = concurrencies.flatMap((concurrency) => [
    { match: 'all', concurrency },
    { match: 'hybrid', concurrency },
  ]);
  const results = configs.map((c) => ({ ...c, rounds: [] as Sample[][] }));
  for (let r = 0; r < rounds; r++) {
    const order = r % 2 === 0 ? results : results.toReversed();
    for (const config of order) {
      config.rounds.push(await run(config.match, config.concurrency, perRound, r * perRound));
    }
  }
  const teiTimes = await teiOnly(100);

  const lines: string[] = [];
  const p = (s = '') => lines.push(s);
  const load = readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' ');
  p(`## 検索全体の時間（${new Date().toISOString()}）`);
  p();
  p(
    `記事 ${noteTotal} 件、意味検索の節 ${chunkTotal} 個（うち乱数のベクトルの節 ${extraChunks} 個）、世代 \`${generation}\`。${rounds} 回 × 1 回に ${perRound} 件、回ごとに組の順を入れ替えた。測り終えたときの load average ${load}`,
  );
  p();
  p(
    '| 一致のしかた | 同時に送る数 | p50（回ごとの中央値、幅） | p95（回ごとの中央値、幅） | 最大 | 失敗 | 全文検索だけに切り替えた |',
  );
  p('| - | - | - | - | - | - | - |');
  for (const { match, concurrency, rounds: rs } of results) {
    const per = rs.map((samples) => samples.map((s) => s.ms).toSorted((a, b) => a - b));
    const p50s = per.map((xs) => percentile(xs, 0.5));
    const p95s = per.map((xs) => percentile(xs, 0.95));
    const all = rs.flat();
    const fallbacks = all.filter((s) => s.semanticSearch === 'unavailable').length;
    const fmt = (xs: number[]) =>
      `${median(xs).toFixed(0)} ms（${Math.min(...xs).toFixed(0)}〜${Math.max(...xs).toFixed(0)}）`;
    p(
      `| ${match} | ${concurrency} | ${fmt(p50s)} | ${fmt(p95s)} | ${Math.max(...all.map((s) => s.ms)).toFixed(0)} ms | ${all.filter((s) => !s.ok).length}/${all.length} | ${match === 'hybrid' ? `${fallbacks}/${all.length}` : '—'} |`,
    );
  }
  p();
  const sortedTotal = teiTimes.total.toSorted((a, b) => a - b);
  const sortedInference = teiTimes.inference.toSorted((a, b) => a - b);
  p(
    `TEI に検索語を 1 つずつ 100 回: 要求全体 p50 ${percentile(sortedTotal, 0.5).toFixed(0)} ms・p95 ${percentile(sortedTotal, 0.95).toFixed(0)} ms、うち推論（x-inference-time）p50 ${percentile(sortedInference, 0.5)} ms・p95 ${percentile(sortedInference, 0.95)} ms`,
  );
  const name = `latency-${extraChunks}-c${concurrencies.join('_')}`;
  writeFileSync(join(out, `${name}.md`), `${lines.join('\n')}\n`);
  writeFileSync(
    join(out, `${name}.json`),
    JSON.stringify({ noteTotal, chunkTotal, extraChunks, results, teiTimes }, null, 1),
  );
  console.log(lines.join('\n'));
} finally {
  if (extraChunks > 0) {
    sql(`delete from search_embedding_chunks where generation = '${generation}' and idx >= 1000`);
  }
}
