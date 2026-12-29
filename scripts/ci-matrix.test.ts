import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import playwright from '../apps/e2e/playwright.config.ts';
import manual from '../apps/e2e/playwright.manual.config.ts';

/** CI は、テストを分けて別々のジョブで走らせる。分け方を変えたときに、どのジョブでも走らないテストが出ないことを確かめる */
const workflows = new URL('../.github/workflows/', import.meta.url);
const workflow = (file: string) =>
  readFileSync(new URL(file, workflows), 'utf8')
    // コメントに書いたもの（行末のコメントも）は走らない
    .replace(/(^|\s)#.*$/gm, '$1');
const ci = workflow('ci.yml');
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

it.each([
  [
    'ci.yml',
    {
      pull_request: {
        branches: ['main'],
        types: ['opened', 'synchronize', 'reopened', 'ready_for_review'],
      },
      push: { branches: ['main'] },
    },
  ],
  [
    'gitleaks.yml',
    {
      pull_request: null,
      workflow_call: { inputs: { from_ci: { type: 'boolean', required: true } } },
    },
  ],
  [
    'oracle.yml',
    { schedule: [{ cron: '27 18 * * 6' }], workflow_call: null, workflow_dispatch: null },
  ],
  ['lock-pull-request.yml', { pull_request: { types: ['opened', 'reopened'] } }],
] as const)('実行者の例外にする %s は、起動条件と権限を広げない', (file, events) => {
  const { on, permissions, jobs } = parse(workflow(file));
  expect(on).toEqual(events);
  if (file === 'oracle.yml') {
    for (const job of [jobs.histories, jobs.gaps]) {
      expect(job.if).not.toContain("github.event_name == 'push'");
      expect(job.if).toContain(
        'github.actor == github.repository_owner && github.triggering_actor == github.repository_owner',
      );
    }
    expect(jobs.gaps.if).toContain("github.event_name == 'pull_request'");
    expect(jobs.histories.if).not.toContain("github.event_name == 'pull_request'");
  }
  expect(workflow(file)).not.toMatch(/\bsecrets\b(?!\.GITHUB_TOKEN\b)|\benvironment:/i);
  expect(permissions).not.toBe('write-all');
  expect(Object.values(permissions)).not.toContain('write');
  for (const [name, job] of Object.entries<{
    permissions?: Record<string, string>;
    steps?: unknown;
  }>(jobs)) {
    if (file === 'lock-pull-request.yml' && name === 'lock') {
      expect(job.permissions).toEqual({ 'pull-requests': 'write' });
      expect(job.steps).toEqual([
        expect.objectContaining({ run: 'gh api -X PUT "repos/$REPO/issues/$PR/lock"' }),
      ]);
    } else {
      expect(job.permissions).not.toBe('write-all');
      expect(Object.values(job.permissions ?? {})).not.toContain('write');
    }
  }
});

it('週次の検査は読み取りに限り、失敗時の通知だけを別のジョブに許す', () => {
  const { jobs, permissions } = parse(workflow('dependency-check.yml'));
  expect(permissions).toEqual({});
  expect(jobs.audit.permissions).toEqual({ contents: 'read' });
  expect(jobs.notify.needs).toBe('audit');
  expect(jobs.notify.if).toContain("needs.audit.result == 'failure'");
  for (const job of [jobs.audit, jobs.notify]) {
    expect(job.if).toContain("github.ref_protected && github.ref == 'refs/heads/main'");
    expect(job.if).toContain('github.actor == github.repository_owner');
    expect(job.if).toContain('github.triggering_actor == github.repository_owner');
  }
  expect(jobs.notify.permissions).toEqual({ issues: 'write' });
  expect(jobs.notify.steps).toEqual([
    expect.objectContaining({ run: expect.stringContaining('gh issue create') }),
  ]);
  expect(jobs.notify.steps[0].uses).toBeUndefined();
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

const check = ci.split(/^ {2}check:$/m)[1]?.split(/^ {2}[\w-]+:$/m)[0] ?? '';
const results = [...check.matchAll(/needs\.([\w-]+)\.result/g)].map(([, job]) => job);
const security = ['gitleaks', 'actionlint', 'zizmor'];

it('マージの条件にする check は、検査をするすべてのジョブの結果を見る', () => {
  const jobs = [...(ci.split(/^jobs:$/m)[1] ?? '').matchAll(/^ {2}([\w-]+):$/gm)].map(
    ([, job]) => job,
  );
  // merged は検査を省けるかを調べ、cache と cache-browsers は次の実行のためのキャッシュを作るだけ
  const checks = jobs.filter(
    (job = '') => !['merged', 'cache', 'cache-browsers', 'check'].includes(job),
  );
  expect(checks).toEqual(expect.arrayContaining(security));
  expect(check.match(/needs: \[(.+)\]/)?.[1]?.split(', ')).toEqual(['merged', ...checks]);
  expect(results).toEqual(checks);
});

it.each([
  ['pull_request', '', []],
  ['push', '', ['oracle']],
  ['push', 'true', ['test', 'e2e', 'oracle']],
] as const)(
  '%s で検査を省ける場合（same=%s）も、秘密情報とワークフローの検査は必須',
  (event, same, skipped) => {
    // check のシェルをそのまま実行して、GitHub に返す終了コードを見る
    const command = check.split('run: |')[1] ?? '';
    function verdict(target = '', result = '') {
      const omit: readonly string[] = skipped;
      const outcomes = results.map((job) => {
        if (job === target) return result;
        return omit.includes(job) ? 'skipped' : 'success';
      });
      return spawnSync('bash', ['-e', '-c', command], {
        env: { GITHUB_EVENT_NAME: event, SAME: same, RESULTS: outcomes.join(' ') },
      }).status;
    }
    expect(verdict()).toBe(0);
    for (const job of security)
      for (const result of ['failure', 'cancelled', 'skipped'])
        expect(verdict(job, result), `${job} ${result}`).toBe(1);
  },
);

it('必須の check は CI だけが報告し、配布前には同じコミットの main の CI を確認する', () => {
  const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));
  expect(files.filter((file) => /^ {2}check:$|^ {4}name: check$/m.test(workflow(file)))).toEqual([
    'ci.yml',
  ]);
  expect(workflow('release.yml')).toContain(
    'actions/workflows/ci.yml/runs?head_sha=$GITHUB_SHA&event=push&branch=main',
  );
});

it('マニュアルの撮影は手順どおり HTTP で起動した画面を開く', () => {
  expect(manual.use?.baseURL).toBe('http://localhost:3000');
  expect(manual.use?.ignoreHTTPSErrors).toBeFalsy();
});

it('main の push はその回のコミットを調べきり、同じ PR の古い実行だけを止める', () => {
  expect(ci.match(/^ {2}group: (.*)$/m)?.[1]).toBe(
    "${{ github.workflow }}-${{ github.event_name == 'push' && github.run_id || github.ref }}",
  );
});

it('人の PR ではレビューが実際に成功し、未解決の指摘がない場合だけ通す', () => {
  const gate = ci.split('  static:\n')[1]?.split('\n      - ')[1] ?? '';
  expect(gate).toContain("github.event_name == 'pull_request' && !endsWith(github.actor, '[bot]')");
  const checkReview = gate.split('run: |')[1] ?? '';
  expect(checkReview).toContain('check_name=review');
  // GitHub への問い合わせだけを置き換える。未解決のスレッドは1行につき1件
  const gh = `gh() {
    if [[ "$2" == graphql ]]; then
      printf '%s' "$THREADS"
    else
      echo "$REVIEW"
    fi
  }`;
  function verdict(review: string, threads = '') {
    return spawnSync('bash', ['-c', gh + '\n' + checkReview], {
      env: {
        REPO: 'o/r',
        HEAD_SHA: 'a',
        OWNER: 'o',
        NAME: 'r',
        PR: '1',
        REVIEW: review,
        THREADS: threads,
      },
    }).status;
  }
  expect(verdict('success')).toBe(0);
  expect(verdict('success', 'x\n')).toBe(1);
  for (const review of ['skipped', 'none', 'in_progress', 'cancelled', 'failure'])
    expect(verdict(review), review).toBe(1);
});
