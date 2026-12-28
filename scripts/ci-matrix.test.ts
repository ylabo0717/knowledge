import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import playwright from '../apps/e2e/playwright.config.ts';
import manual from '../apps/e2e/playwright.manual.config.ts';

/** CI は、テストを分けて別々のジョブで走らせる。分け方を変えたときに、どのジョブでも走らないテストが出ないことを確かめる */
const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  // コメントに書いたもの（行末のコメントも）は走らない
  .replace(/(^|\s)#.*$/gm, '$1');
const all = (pattern: RegExp) => [...ci.matchAll(pattern)].map((match) => match.slice(1));

/** 「1/3」の形で分けたテストの、分けた数だけの番号がそろっているか */
function expectComplete(shards: string[]) {
  const total = Number(shards[0]?.split('/')[1]);
  expect(shards).toEqual(Array.from({ length: total }, (_, i) => `${i + 1}/${total}`));
}

it('「ほか」のジョブで除いたパッケージのテストは、専用のジョブがすべて走らせる', () => {
  const excluded = all(/--filter=!(\S+)/g).flat();
  const own = all(/pnpm --filter (\S+) test(?: --shard=(\d+\/\d+))?/g);
  expect(new Set(own.map(([name]) => name))).toEqual(new Set(excluded));
  for (const name of excluded) {
    const rows = own.filter(([other]) => other === name).map(([, shard]) => shard ?? '1/1');
    expectComplete(rows);
  }
});

it('リポジトリ全体のテスト（test:repo）を、どれかのジョブが走らせる', () => {
  expect(all(/\bpnpm test:repo\b/g)).toHaveLength(1);
});

it('E2E テストは、すべてのプロジェクトのすべての分割を走らせる', () => {
  const rows = all(/\{ project: (\S+), shard: (\d+\/\d+)(?:, browser: \w+)? \}/g);
  // ほかのプロジェクトが頼るもの（データの用意）と、その後始末は、頼る側と一緒に走る
  const needed = new Set(
    playwright.projects?.flatMap(({ dependencies = [], teardown = [] }) =>
      dependencies.concat(teardown),
    ),
  );
  const names = playwright.projects?.map(({ name = '' }) => name).filter((n) => !needed.has(n));
  expect(new Set(rows.map(([project]) => project))).toEqual(new Set(names));
  for (const name of names ?? [])
    expectComplete(rows.filter(([project]) => project === name).map(([, shard = '']) => shard));
});

it('E2E テストのジョブは使うブラウザーを入れ、どのブラウザーも main でキャッシュに入れる', () => {
  const used = new Map(
    playwright.projects?.map(({ name, use }) => [name, use?.defaultBrowserType ?? 'chromium']),
  );
  for (const [project, browser] of all(
    /\{ project: (\S+), shard: [^,}]+?(?:, browser: (\w+))? \}/g,
  ))
    expect(browser ?? 'chromium').toBe(used.get(project));
  const [saved = []] = all(/^ +browser: \[(.+)\]$/gm);
  expect(new Set(saved[0]?.split(', '))).toEqual(new Set(used.values()));
});

it('マージの条件にする check は、検査をするすべてのジョブの結果を見る', () => {
  const jobs = [...(ci.split(/^jobs:$/m)[1] ?? '').matchAll(/^ {2}([\w-]+):$/gm)].map(
    ([, job]) => job,
  );
  // merged は検査を省けるかを調べ、cache と cache-browsers は次の実行のためのキャッシュを作るだけ
  const checks = jobs.filter(
    (job = '') => !['merged', 'cache', 'cache-browsers', 'check'].includes(job),
  );
  const [results = []] = all(/^ +RESULTS: (.+)$/gm);
  expect([...(results[0] ?? '').matchAll(/needs\.(\w+)\.result/g)].map(([, job]) => job)).toEqual(
    checks,
  );
});

it('マニュアルの撮影は手順どおり HTTP で起動した画面を開く', () => {
  expect(manual.use?.baseURL).toBe('http://localhost:3000');
  expect(manual.use?.ignoreHTTPSErrors).toBeFalsy();
});
