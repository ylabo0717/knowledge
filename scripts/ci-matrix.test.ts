import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import playwright from '../apps/e2e/playwright.config.ts';
import manual from '../apps/e2e/playwright.manual.config.ts';
import { missingConfirmations } from './check-confirmations.mjs';

/** CI は、テストを分けて別々のジョブで走らせる。分け方を変えたときに、どのジョブでも走らないテストが出ないことを確かめる */
const workflows = new URL('../.github/workflows/', import.meta.url);
const workflow = (file: string) =>
  readFileSync(new URL(file, workflows), 'utf8')
    // コメントに書いたもの（行末のコメントも）は走らない
    .replace(/(^|\s)#.*$/gm, '$1');
const ci = workflow('ci.yml');
const workflowCI = parse(readFileSync(new URL('ci.yml', workflows), 'utf8'));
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
    for (const job of [jobs.histories, jobs.changed, jobs.gaps]) {
      expect(job.if).not.toContain("github.event_name == 'push'");
      expect(job.if).toContain(
        'github.actor == github.repository_owner && github.triggering_actor == github.repository_owner',
      );
    }
    expect(jobs.gaps.if).toContain("github.event_name == 'pull_request'");
    expect(jobs.changed.if).toBe(jobs.gaps.if);
    expect(jobs.known.needs).toBe('changed');
    expect(jobs.known.if).toBe("needs.changed.outputs.found == 'true'");
    expect(jobs.replay.needs).toBe('changed');
    expect(jobs.replay.if).toBe("needs.changed.outputs.replay == 'true'");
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

/** 種類のラベルの決め方は .claude/skills/create-issue/SKILL.md */
it('ワークフローが登録する issue には、種類のラベルを 1 つだけ付ける', () => {
  const commands = readdirSync(workflows).flatMap(
    (file) => workflow(file).match(/gh issue create.*/g) ?? [],
  );
  expect(commands).not.toEqual([]);
  for (const command of commands) {
    expect(command.match(/--label (bug|enhancement|documentation)\b/g)).toHaveLength(1);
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

it('以前検出した変異は、自動保存も編集画面も、分けたすべてを PR で調べる', () => {
  const { known } = parse(workflow('oracle.yml')).jobs;
  const rows: { suite: string; shard: string }[] = known.strategy.matrix.include;
  expect(new Set(rows.map(({ suite }) => suite))).toEqual(new Set(['autosave', 'other']));
  for (const name of ['autosave', 'other'])
    expectComplete(rows.filter(({ suite }) => suite === name).map(({ shard }) => shard));
});

it('変えた行の変異検査は、変えた行数で決めた分け方のとおりに、すべての番号を走らせる', () => {
  const { gaps } = parse(workflow('oracle.yml')).jobs;
  expect(gaps.needs).toBe('changed');
  expect(gaps.strategy.matrix).toBe('${{ fromJSON(needs.changed.outputs.gaps) }}');
  const judge = gaps.steps.find(({ run }: { run?: string }) => run?.includes('oracle-gaps '));
  expect(judge.env.DIFF_SHARD).toBe('${{ matrix.shard }}');
});

it.each(['schedule', 'workflow_dispatch'])(
  '%s では、変異検査で全体を調べ、以前検出した変異もすべて照合する',
  (event) => {
    const { changed } = parse(workflow('oracle.yml')).jobs;
    const { run } = changed.steps.find(({ id }: { id?: string }) => id === 'changed');
    const dir = mkdtempSync(join(tmpdir(), 'oracle-changed-'));
    const output = join(dir, 'output');
    const root = join(import.meta.dirname, '..');
    const env = { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output };
    const { status } = spawnSync('bash', ['-e', '-c', run], { cwd: root, env });
    const lines = readFileSync(output, 'utf8').split('\n');
    rmSync(dir, { recursive: true });
    expect(status).toBe(0);
    const [, gaps = ''] = lines[0]?.split(/^gaps=/) ?? [];
    const { include }: { include: { suite: string; shard: string }[] } = JSON.parse(gaps);
    for (const name of ['core', 'autosave', 'other']) {
      const shards = include.filter(({ suite }) => suite === name).map(({ shard }) => shard);
      expectComplete(shards);
      // 1 台では 60 分の上限に収まらない（#653）
      expect(shards.length, name).toBeGreaterThan(1);
    }
    // GitHub が 1 つの行列から作れるジョブは 256 まで。近づいたら、行列を検査ごとに分けるか 1 台の行数を増やす
    expect(include.length).toBeLessThan(230);
    expect(lines.slice(1)).toEqual(['found=true', 'replay=true', '']);
  },
);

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
    const command = workflowCI.jobs.check.steps[0].run;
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

describe('CI が 5 分を超えたときの警告', () => {
  const slow = workflowCI.jobs.check.steps[1];
  const at = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000', '');
  const job = (name: string, created: number, started: number, completed: number) => ({
    name,
    conclusion: 'success',
    created_at: at(created),
    started_at: at(started),
    completed_at: at(completed),
  });
  /** 実行の開始から `total` 秒で check が始まったときの出力。GitHub の応答だけを置き換える */
  function output(total: number) {
    const jobs = [
      job('速い', 0, 5, 60),
      job('待った', 10, 130, total - 1),
      job('長い', 0, 5, total - 2),
      { ...job('飛ばした', 0, total, total), conclusion: 'skipped' },
      { ...job('check', total, total, 0), conclusion: null, completed_at: null },
    ];
    const gh = `gh() {
      [[ "$2" == "repos/o/r/actions/runs/7/jobs?per_page=100" ]] && echo "$JOBS"
    }`;
    const { status, stdout, stderr } = spawnSync('bash', ['-c', `${gh}\n${slow.run}`], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        REPO: 'o/r',
        RUN_ID: '7',
        JOBS: JSON.stringify({ jobs }),
      },
    });
    expect(stderr).toBe('');
    expect(status).toBe(0);
    return stdout;
  }

  it('ちょうど 5 分までは、時間だけを知らせる', () => {
    expect(output(300).trim()).toBe('::notice title=CI の時間::5 分 0 秒');
  });

  it('5 分を超えたら、かかった時間と、遅く終わったジョブの実行と空き待ちの時間を警告する', () => {
    expect(output(301).trim()).toBe(
      '::warning title=CI が 5 分を超えた::5 分 1 秒かかった。遅く終わった順に、' +
        '待った: 実行 2 分 50 秒・空き待ち 2 分 0 秒、長い: 実行 4 分 54 秒・空き待ち 0 分 5 秒、速い: 実行 0 分 55 秒・空き待ち 0 分 5 秒。' +
        '対応は CLAUDE.md「プルリクエストの流れ」の 7',
    );
  });

  it('混み具合で変わる時間を、マージの合否に使わない', () => {
    expect(slow['continue-on-error']).toBe(true);
  });
});

describe('一度落ちたテストの記録', () => {
  const step = workflowCI.jobs.check.steps.find(
    ({ name }: { name?: string }) => name === '一度落ちたテストが記録されているかの確認',
  );
  const url = (id: number) => `https://github.com/o/r/actions/runs/7/job/${id}`;
  const job = (
    id: number,
    failed = 'E2E テスト',
    { name = 'E2E（flows 1/3）', at = '1' } = {},
  ) => ({
    id,
    name,
    started_at: at,
    html_url: url(id),
    steps: [
      { name: '準備', conclusion: 'success' },
      { name: failed, conclusion: 'failure' },
    ],
  });
  const written = (body: string | null, { login = 'o', at = 'issues/1' } = {}) => ({
    body,
    user: { login },
    html_url: `https://github.com/o/r/${at}`,
  });
  type GitHub = { issues?: object[]; comments?: object[]; broken?: string };
  /** 同じコミットの実行ごとの、すべての回のジョブと、issue・コメントを渡して走らせる。GitHub の応答だけを置き換える */
  function record(runs: object[][], { issues = [], comments = [], broken = '' }: GitHub = {}) {
    const answers: Record<string, unknown> = {
      'actions/workflows/ci.yml/runs?head_sha=abc&per_page=100': {
        // 新しい実行から並ぶ
        workflow_runs: runs
          .map((_, id) => ({ id, created_at: `2026-01-0${id + 1}T00:00:00Z` }))
          .reverse(),
      },
      'issues?state=all&since=2026-01-01T00:00:00Z&per_page=100': issues,
      'issues/comments?since=2026-01-01T00:00:00Z&per_page=100': comments,
    };
    runs.forEach((jobs, id) => {
      answers[`actions/runs/${id}/jobs?filter=all&per_page=100`] = { jobs };
    });
    const gh = `gh() {
      local path="\${@: -1}"
      [[ -n "$BROKEN" && "$path" == *"$BROKEN"* ]] && return 1
      jq -ce --arg path "\${path#repos/o/r/}" '.[$path]' <<< "$ANSWERS"
    }`;
    const { status, stdout } = spawnSync('bash', ['-c', `${gh}\n${step.run}`], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        REPO: 'o/r',
        OWNER: 'o',
        HEAD_SHA: 'abc',
        TEST_STEPS: step.env.TEST_STEPS,
        ANSWERS: JSON.stringify(answers),
        BROKEN: broken,
      },
    });
    return { status, stdout };
  }
  const passed = { ...job(20), steps: [{ name: 'E2E テスト', conclusion: 'success' }] };

  it('一度も落ちていなければ通す', () => {
    expect(record([[passed]])).toEqual({ status: 0, stdout: '' });
  });

  it('同じコミットの再実行や、ready にし直した新しい実行で通っただけでは、マージの条件を満たさない', () => {
    expect(step.if).toBeUndefined();
    expect(step['continue-on-error']).toBeUndefined();
    for (const runs of [[[job(12), passed]], [[job(12)], [passed]]]) {
      const { status, stdout } = record(runs);
      expect(status).toBe(1);
      expect(stdout).toContain('E2E（flows 1/3） は同じコミットで一度落ちた');
      expect(stdout).toContain(url(12));
    }
  });

  it('落ちたジョブの URL を、オーナーが issue の本文かコメントに書けば通す', () => {
    for (const body of [url(12), `落ちた実行は${url(12)}。`, `[ログ](${url(12)}#step:9:1)\n続き`]) {
      expect(record([[job(12)]], { issues: [written(body)] }).status, body).toBe(0);
      expect(record([[job(12)]], { comments: [written(body)] }).status, body).toBe(0);
    }
  });

  it('ほかの人の書き込み、プルリクエスト、別のジョブの URL は、記録と見なさない', () => {
    const notRecords: GitHub[] = [
      { issues: [written(url(12), { login: 'x' })] },
      { comments: [written(url(12), { login: 'x' })] },
      { issues: [written(url(12), { at: 'pull/2' })] },
      { comments: [written(url(12), { at: 'pull/2#issuecomment-1' })] },
      { issues: [written(url(123)), written(null)] },
    ];
    for (const input of notRecords)
      expect(record([[job(12)]], input).status, JSON.stringify(input)).toBe(1);
  });

  it('落ちたものが複数あれば、すべての記録を求める', () => {
    const issues = [written(url(12))];
    const { status, stdout } = record([[job(12), job(13, 'テスト', { name: 'テスト（API）' })]], {
      issues,
    });
    expect(status).toBe(1);
    expect(stdout).toContain(url(13));
    expect(stdout).not.toContain(url(12));
    expect(record([[job(12), job(14, 'E2E テスト', { at: '2' })]], { issues }).status).toBe(1);
    // 再実行しなかったジョブは、次の回にも載る
    expect(record([[job(15), job(12)]], { issues }).status).toBe(0);
  });

  it('準備や、外の状態で変わる検査が落ちただけなら、記録を求めない', () => {
    for (const name of ['Run ./.github/actions/setup', '自動レビューが収束しているかの確認'])
      expect(record([[job(12, name)]]).status, name).toBe(0);
  });

  it('GitHub から読めなければ通さない', () => {
    // 2 つの実行のうち、先に読むほうだけが失敗する
    expect(record([[passed], [job(12)]], { broken: 'runs/1/jobs' }).status).not.toBe(0);
    for (const broken of ['workflows/ci.yml', 'jobs?', 'issues?', 'comments?'])
      expect(record([[job(12)]], { issues: [written(url(12))], broken }).status, broken).not.toBe(
        0,
      );
  });

  it('テストのジョブのステップは、準備のほかはすべて見る', () => {
    const { changed, gaps, known, replay } = parse(workflow('oracle.yml')).jobs;
    const { test, e2e } = workflowCI.jobs;
    const names = [test, e2e, changed, gaps, known, replay]
      .flatMap(({ steps }) => steps)
      .filter(
        ({ run, if: condition }) =>
          run && !condition?.includes("github.event_name != 'pull_request'"),
      )
      .map(({ name }) => name);
    const preparation = ['ミドルウェアを待つ', '裏で進めた準備を待つ', '変えた行を調べる'];
    expect(new Set(names)).toEqual(new Set([...step.env.TEST_STEPS.split('\n'), ...preparation]));
  });

  it('E2E テストは、落ちたものをその場でやり直して隠さない', () => {
    expect(playwright.retries).toBe(0);
    expect(playwright.projects?.filter(({ retries }) => retries)).toEqual([]);
  });
});

it('センサーの比較はオーナーが main で手動実行し、読み取りだけで同じ条件を試す', () => {
  const source = workflow('sensor-trial.yml');
  const trial = parse(source);
  expect(trial.on).toEqual({ workflow_dispatch: null });
  expect(trial.permissions).toEqual({ contents: 'read' });
  expect(Object.keys(trial.jobs)).toEqual(['compare']);
  const job = trial.jobs.compare;
  expect(job.permissions).toBeUndefined();
  expect(job.if).toBe(
    "github.repository == 'ylabo0717/knowledge' && github.ref == 'refs/heads/main' && " +
      'github.actor == github.repository_owner && github.triggering_actor == github.repository_owner',
  );
  expect(job.strategy.matrix).toEqual({
    sample: [1, 2, 3, 4, 5],
    runner: ['ubuntu-latest', 'ubuntu-26.04-arm'],
    mode: ['control', 'sensor'],
  });
  expect(job['runs-on']).toBe('$' + '{{ matrix.runner }}');
  expect(job.steps[0].with['persist-credentials']).toBe(false);
  const trialStep = job.steps.at(-1);
  expect(trialStep.env.MODE).toBe('$' + '{{ matrix.mode }}');
  expect(trialStep.run).toBe('.github/scripts/sensor-trial.sh');
  expect(source).not.toMatch(/secrets|upload-artifact/);
});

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

const [checkout] = workflowCI.jobs.static.steps;
const gate = workflowCI.jobs.static.steps.find(
  (step: { name?: string }) => step.name === '自動レビューが収束しているかの確認',
);
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const dependabot = { id: 49699333, login: 'dependabot[bot]' };
const owner = { id: 1, login: 'o' };
const signed = {
  sha: head,
  author: dependabot,
  committer: { id: 19864447, login: 'web-flow' },
  commit: {
    verification: { verified: true },
    message:
      'Update\n---\nupdated-dependencies:\n- dependency-name: foo\n- dependency-name: "bar"\n- dependency-name: a/b\n- dependency-name: actions/cache\n- dependency-name: "@types/node"\n...',
  },
};

function update(filename: string, from: string, to: string) {
  return {
    filename,
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: `@@ -3 +3 @@\n-${from}\n+${to}`,
  };
}
const manifest = update('apps/api/package.json', '    "foo": "^1.0.0"', '    "foo": "^1.1.0"');
const action = update(
  '.github/workflows/ci.yml',
  `  - uses: a/b@${base} # v1`,
  `  - uses: a/b@${head} # v2`,
);
const image = (tag: string, digest: string) => `a/b:${tag}@sha256:${digest.repeat(64)}`;

it('main への push ではレビューを求めず、ドラフト解除を含むすべての PR で main の判定を使う', () => {
  expect(workflowCI.on.pull_request.types).toEqual([
    'opened',
    'synchronize',
    'reopened',
    'ready_for_review',
  ]);
  expect(gate.if).toBe("github.event_name == 'pull_request'");
  expect(checkout.if).toBe(
    "github.event_name == 'pull_request' && github.event.pull_request.user.id == 49699333",
  );
  expect(checkout.with.ref).toBe('$' + '{{ github.event.pull_request.base.sha }}');
  expect(checkout.with['persist-credentials']).toBe(false);
});

function verdict({
  actor = dependabot,
  trigger = actor.login,
  author = dependabot,
  repo = 'o/r',
  files = [manifest],
  commits = [signed],
  count = files.length,
  current = head,
  review = 'skipped',
  status = 'completed',
  threads = '',
  error = '',
  event = 'opened',
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-review-'));
  const eventPath = join(dir, 'event.json');
  writeFileSync(
    eventPath,
    JSON.stringify({
      action: event,
      pull_request: {
        user: author,
        head: { repo: { full_name: repo }, sha: head },
        base: { sha: base },
        changed_files: count,
        commits: commits.length,
      },
    }),
  );
  // GitHub の応答だけ置き換え、問い合わせる対象とシェルの終了コードを確かめる。
  const gh = `gh() {
    case "$2" in
      repos/o/r/pulls/1) echo "$CURRENT";;
      repos/o/r/compare/$BASE_SHA...$HEAD_SHA) [[ "$ERROR" != compare ]] && echo "$COMPARE";;
      "repos/o/r/commits/$HEAD_SHA/check-runs?check_name=review&app_id=15368")
        [[ "$ERROR" != checks && "$3" == --jq ]] && jq -r "$4" <<< "$CHECKS";;
      graphql) [[ "$ERROR" != threads ]] && printf '%s' "$THREADS";;
      *) return 1;;
    esac
  }`;
  try {
    return spawnSync('bash', ['-c', `${gh}\n${gate.run}`], {
      env: {
        PATH: process.env.PATH,
        REPO: 'o/r',
        OWNER: 'o',
        NAME: 'r',
        PR: '1',
        HEAD_SHA: head,
        BASE_SHA: base,
        GITHUB_ACTOR: actor.login,
        GITHUB_ACTOR_ID: String(actor.id),
        GITHUB_TRIGGERING_ACTOR: trigger,
        GITHUB_EVENT_PATH: eventPath,
        CURRENT: current,
        CHECKS: JSON.stringify({
          check_runs: review === 'none' ? [] : [{ status, conclusion: review }],
        }),
        THREADS: threads,
        ERROR: error,
        COMPARE: JSON.stringify({ files, commits, total_commits: commits.length }),
      },
    }).status;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const from = image('1.2.0', 'a');
const to = image('1.3.0', 'b');
it.each([
  [
    manifest,
    update('pnpm-workspace.yaml', '  bar: 1.0.0', '  bar: 1.0.1'),
    update('pnpm-lock.yaml', '  foo@1.0.0:', '  foo@1.1.0:'),
  ],
  [action, { ...action, filename: '.github/actions/setup/action.yml' }],
  [update('deploy/Dockerfile', `FROM ${from} AS base`, `FROM ${to} AS base`)],
  [update('docker/postgres/Dockerfile', `FROM ${from}`, `FROM ${to}`)],
  ...['docker-compose.yml', 'deploy/compose.yaml', 'deploy/monitoring/compose.yaml'].map((path) => [
    update(path, `    image: ${from}`, `    image: ${to}`),
  ]),
])('Dependabot が依存の版だけを更新したときは Claude レビューを求めない %#', (...files) => {
  expect(verdict({ files }), files[0]?.filename).toBe(0);
});

it('actions/cache のサブパスを維持した更新だけを同じ action の更新と認める', () => {
  const cache = (path: string) =>
    update(
      '.github/actions/build/action.yml',
      `    uses: actions/cache/restore@${base} # v1`,
      `    uses: actions/cache/${path}@${head} # v2`,
    );
  expect(verdict({ files: [action, cache('restore')] })).toBe(0);
  expect(verdict({ files: [action, cache('save')] })).toBe(1);
});

function lockUpdate(extra: string, old = 'foo@1.0.0', next = 'foo@1.1.0') {
  const patch = [
    '@@ -4 +4 @@',
    `-  ${old}:`,
    `+  ${next}:`,
    '@@ -21,2 +21,2 @@',
    ...extra.split('\n'),
  ];
  return {
    filename: 'pnpm-lock.yaml',
    status: 'modified',
    additions: patch.filter((line) => line.startsWith('+')).length,
    deletions: patch.filter((line) => line.startsWith('-')).length,
    patch: patch.join('\n'),
  };
}

it.each([
  "   '@sample/cli@1.0.0':\n-    hasBin: true\n+    hasBin: false",
  ' overrides:\n-  other: 1.0.0\n+  other: 1.1.0',
  '     other:\n-      specifier: 1.0.0\n+      specifier: 1.1.0',
  '       other:\n-        version: 1.0.0\n+        version: 1.1.0',
  '-  other@1.0.0:\n+  other@1.1.0:',
])('lockfile の別の依存に変更が混ざるとレビューを求める %#', (extra) => {
  expect(verdict({ files: [manifest, lockUpdate(extra)] })).toBe(1);
});

it('更新した依存が使う間接依存の版も変わる場合はレビューを省ける', () => {
  const lock = lockUpdate(
    [
      '-  helper@2.0.0:',
      '+  helper@2.0.1:',
      '     hasBin: true',
      '@@ -50,3 +50,3 @@',
      '-  foo@1.0.0:',
      '+  foo@1.1.0:',
      '     dependencies:',
      '-      helper: 2.0.0',
      '+      helper: 2.0.1',
    ].join('\n'),
  );
  expect(verdict({ files: [manifest, lock] })).toBe(0);
});

it('追加された間接依存に廃止の案内や同梱するパッケージがあっても更新を認める', () => {
  const lock = lockUpdate(
    [
      '+  helper@2.0.1:',
      "+    deprecated: 'Moved to https://example.com/helper'",
      '+    bundledDependencies:',
      "+      - '@sample/cli'",
      '@@ -50 +50,3 @@',
      '-  foo@1.0.0: {}',
      '+  foo@1.1.0:',
      '+    dependencies:',
      '+      helper: 2.0.1',
    ].join('\n'),
  );
  expect(verdict({ files: [manifest, lock] })).toBe(0);
});

const peer = (changes: string) =>
  lockUpdate(changes, "'@types/node@26.6.12'", "'@types/node@26.6.13'");

it('peer の更新だけが別の依存の版・キー・参照に反映された場合も認める', () => {
  const lock = peer(
    [
      '       vitest:',
      '         specifier: 5.1.2',
      '-        version: 5.1.2(@types/node@26.6.12)(vite@8.3.8(@types/node@26.6.12))',
      '+        version: 5.1.2(@types/node@26.6.13)(vite@8.3.8(@types/node@26.6.13))',
      '@@ -50,3 +50,3 @@',
      '-  sharp@0.35.6(@types/node@26.6.12):',
      '+  sharp@0.35.6(@types/node@26.6.13):',
      '     dependencies:',
      '-      vite: 8.3.8(@types/node@26.6.12)',
      '+      vite: 8.3.8(@types/node@26.6.13)',
    ].join('\n'),
  );
  expect(verdict({ files: [lock] })).toBe(0);
});

it.each([
  'sharp@0.36.0(@types/node@26.6.13)(vite@8.3.8):',
  'sharp@0.35.6(@types/node@26.6.14)(vite@8.3.8):',
  'sharp@0.35.6(@types/node@26.6.13)(vite@8.3.9):',
  'sharp@0.35.6(@types/node@26.6.13)(vite@8.3.8):\n-    hasBin: true\n+    hasBin: false',
])('peer の更新に無関係な差分を混ぜたらレビューを求める %#', (after) => {
  const lock = peer(`-  sharp@0.35.6(@types/node@26.6.12)(vite@8.3.8):\n+  ${after}`);
  expect(verdict({ files: [lock] })).toBe(1);
});

it('まとめ更新に入った依存が参照していても、対象外の peer の版は変えられない', () => {
  const lock = peer(
    '-  foo@1.0.0(@types/node@26.6.12)(vite@8.3.8):\n+  foo@1.0.0(@types/node@26.6.13)(vite@8.3.9):',
  );
  expect(verdict({ files: [lock] })).toBe(1);
});

it.each([
  { author: owner },
  { author: { ...dependabot, id: 1 } },
  { repo: 'other/r' },
  { actor: owner },
  { actor: { ...dependabot, id: 1 } },
  { trigger: owner.login },
  { actor: { id: 2, login: 'other[bot]' } },
  { commits: [] },
  { commits: [{ ...signed, sha: base }] },
  { commits: [{ ...signed, author: owner, sha: base }, signed], event: 'synchronize' },
  { commits: [{ ...signed, committer: owner }] },
  { commits: [{ ...signed, commit: { ...signed.commit, message: 'Update' } }] },
  { commits: [{ ...signed, commit: { ...signed.commit, verification: { verified: false } } }] },
  { files: [] },
  { files: [update('pnpm-lock.yaml', '  other@1.0.0:', '  other@1.1.0:')] },
  { files: [manifest, action] },
  { count: 2 },
  { error: 'compare' },
  { files: [manifest, { ...manifest, filename: 'index.ts' }] },
])(
  '作成者・実行者・再実行者やコミットの出所、差分の全体を確かめられなければレビューを求める %#',
  (input) => {
    expect(verdict(input), JSON.stringify(input)).toBe(1);
  },
);

it.each([
  { ...manifest, filename: 'index.ts' },
  { ...manifest, status: 'renamed' },
  { ...manifest, patch: '' },
  update('package.json', '    "other": "1.0.0"', '    "other": "1.1.0"'),
  { ...manifest, additions: 2 },
  update('package.json', '    "test": "vitest"', '    "test": "other"'),
  update('pnpm-workspace.yaml', 'minimumReleaseAge: 1440', 'minimumReleaseAge: 0'),
  update('pnpm-lock.yaml', '  autoInstallPeers: true', '  autoInstallPeers: false'),
  update('deploy/compose.yaml', '    command: one', '    command: two'),
  update('deploy/Dockerfile', 'RUN one', 'RUN two'),
  update(action.filename, '  contents: read', '  contents: write'),
  update(action.filename, '  - run: one', '  - run: two'),
  { ...action, patch: action.patch.replace(`a/b@${head}`, `a/c@${head}`) },
  { ...action, patch: `${action.patch}\n+    run: other`, additions: 2 },
])('$filename で実行する内容や権限、参照先の名前などを変えた場合はレビューを求める %#', (file) => {
  expect(verdict({ files: [file] }), file.patch).toBe(1);
});

it.each(['opened', 'synchronize', 'reopened', 'ready_for_review'])(
  '%s で最新コミットのレビューが成功し、未解決の指摘がない場合だけ通す',
  (event) => {
    const input = { actor: owner, author: owner, event, review: 'success' };
    expect(verdict(input)).toBe(0);
    expect(verdict({ ...input, current: base })).toBe(1);
    expect(verdict({ ...input, threads: 'x\n' })).toBe(1);
    expect(verdict({ ...input, status: 'in_progress' })).toBe(1);
    for (const review of ['skipped', 'none', 'cancelled', 'failure'])
      expect(verdict({ ...input, review }), review).toBe(1);
  },
);
it('判定情報が取れない場合やオーナーの再実行でも通常のレビューに戻す', () => {
  for (const error of ['checks', 'threads'])
    expect(verdict({ actor: owner, review: 'success', error })).toBe(1);
  expect(verdict({ trigger: owner.login, review: 'success' })).toBe(0);
  expect(verdict({ error: 'compare', review: 'success' })).toBe(0);
});

it('APIの実行結果から、確認を伴う操作の検査漏れを見つける', () => {
  const api = parse(ci).jobs.test.strategy.matrix.include.find(
    (job: { name: string }) => job.name === 'API',
  );
  expect(api.run.trim()).toBe(
    'pnpm --filter @knowledge/api test --reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/api.json"\nnode scripts/check-confirmations.mjs "$RUNNER_TEMP/api.json"',
  );
  const file = 'notes.test.ts';
  const checks = { 'DELETE /notes/{id}': { file, titles: ['移動', '復元'] } };
  const result = (...statuses: string[]) => ({
    name: join(process.cwd(), 'apps/api/src', file),
    assertionResults: statuses.map((status, i) => ({ title: i ? '復元' : '移動', status })),
  });
  expect(missingConfirmations({ testResults: [] }, {})).not.toEqual([]);
  expect(
    missingConfirmations({ testResults: [] }, { 'DELETE /notes/{id}': { file, titles: [] } }),
  ).not.toEqual([]);
  const pass = result('passed', 'passed');
  expect(missingConfirmations({ testResults: [pass] }, checks)).toEqual([]);
  for (const suite of [
    result('passed'),
    result('passed', 'pending'),
    result('passed', 'todo'),
    result('passed', 'failed'),
    result('passed', 'passed', 'passed'),
    { ...pass, name: 'other.test.ts' },
  ]) {
    expect(missingConfirmations({ testResults: [suite] }, checks).length).toBeGreaterThan(0);
  }
});
