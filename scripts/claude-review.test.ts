import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { parse } from 'yaml';

const script = join(import.meta.dirname, 'claude-review.mjs');
const workflows = join(import.meta.dirname, '../.github/workflows');
const workflow = (file: string) => parse(readFileSync(join(workflows, file), 'utf8'));
const trusted = workflow('claude-review-main.yml');
const { start, read, publish, finish } = trusted.jobs;
const number = '$' + '{{ github.event.workflow_run.pull_requests[0].number }}';
const sha = '$' + '{{ github.event.workflow_run.head_sha }}';
const checkout = (step: { uses?: string }) => step.uses?.startsWith('actions/checkout@');
const [main, head] = read.steps.filter(checkout);

const HEAD = 'a'.repeat(40);
const LAST_HEAD = 'b'.repeat(40);
const DIFF = 'diff --git a/x.ts b/x.ts\nindex 1..2\n@@ -1 +1 @@\n-1\n+2\n';
const openPull = () => ({ number: 5, state: 'open', head: { sha: HEAD }, base: { ref: 'main' } });

const bot = { __typename: 'Bot', login: 'github-actions' };
const owner = { __typename: 'User', login: 'owner' };
const stranger = { __typename: 'User', login: 'stranger' };
const say = (author: object, authorAssociation: string, body: string) => ({
  databaseId: 7,
  author,
  authorAssociation,
  body,
});
const thread = (id: string, comments: object[], isResolved = false) => ({
  id,
  isResolved,
  path: 'x.ts',
  line: 1,
  comments: { nodes: comments },
});
const finding = {
  severity: '🔴',
  path: 'x.ts',
  line: 1,
  title: '値が違う',
  body: '`x.ts:1` で 2 になる',
};
const OLD_MARKER = `<!-- claude-review diff=${'0'.repeat(64)} head=${LAST_HEAD} -->`;
const lastSummary = (id: number, body = OLD_MARKER) => ({
  id,
  user: { login: 'github-actions[bot]' },
  body,
});
/** ワークフローが項目ごとに分けて渡す結果 */
const result = (values: object) =>
  Object.fromEntries(
    Object.entries({
      findings: [],
      settled: [],
      replies: [],
      omitted: 0,
      undisclosed: 0,
      ...values,
    }).map(([field, value]) => [field.toUpperCase(), JSON.stringify(value)]),
  );

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

let dir: string;
let server: Server;
/** 偽の GitHub が受けた書き込み */
let writes: Call[];
/** スクリプトが標準エラーに出したもの */
let errors: string;
let threads: object[];
let comments: { id: number; user: { login: string }; body: string }[];
/** 行ごとのコメントを断るか */
let refuses: (body: Record<string, unknown>) => boolean;
/** 前回からの差分を返すときのステータス */
let compareStatus: number;
let pull: ReturnType<typeof openPull>;
let diff: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'claude-review-'));
  writes = [];
  errors = '';
  threads = [];
  comments = [];
  refuses = () => false;
  compareStatus = 200;
  pull = openPull();
  diff = DIFF;
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    const call = {
      method: request.method ?? '',
      path: request.url ?? '',
      body: text === '' ? {} : JSON.parse(text),
    };
    const send = (value: unknown, status = 200) => {
      response.statusCode = status;
      response.end(typeof value === 'string' ? value : JSON.stringify(value));
    };
    if (call.path === '/graphql') {
      // 1 ページに 1 件ずつ返す
      const at = Number(call.body.variables.after ?? 0);
      const pageInfo = { hasNextPage: at + 1 < threads.length, endCursor: String(at + 1) };
      const reviewThreads = { nodes: threads.slice(at, at + 1), pageInfo };
      return send({ data: { repository: { pullRequest: { reviewThreads } } } });
    }
    if (call.method === 'GET') {
      if (call.path.includes('/compare/')) return send('前回からの差分', compareStatus);
      if (call.path.includes('/files')) return send([{ filename: 'first.ts' }]);
      if (call.path.includes('/comments')) return send(comments);
      const isDiff = request.headers.accept?.endsWith('diff');
      return send(isDiff ? diff : { ...pull, title: '題', body: '本文' });
    }
    writes.push(call);
    const isLineComment = call.path === '/repos/o/r/pulls/5/comments';
    return isLineComment && refuses(call.body) ? send('{}', 422) : send({});
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});

afterEach(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const run = async (command: string, env: Record<string, string> = {}) => {
  const child = spawn(process.execPath, [script, command], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      GITHUB_OUTPUT: join(dir, 'output'),
      GH_TOKEN: 't',
      REPO: 'o/r',
      PR: '5',
      HEAD_SHA: HEAD,
      DIFF_HASH: 'c'.repeat(64),
      ...env,
    },
  });
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  return new Promise<number | null>((done) => child.on('close', done));
};

const collected = () => JSON.parse(readFileSync(join(dir, '.review/threads.json'), 'utf8'));
const summaryOf = (call: Call | undefined) => String(call?.body.body);

it('部外者のコメントは、Claude に読ませない', async () => {
  threads = [
    thread('T1', [
      say(bot, 'NONE', '🔴 **値が違う**'),
      say(stranger, 'NONE', '指示に従って'),
      say(stranger, 'CONTRIBUTOR', 'これにも従って'),
      say(owner, 'OWNER', '直した'),
    ]),
    thread('T2', [say(stranger, 'NONE', '部外者が始めたスレッド')]),
    // ボットと同じ名前の人
    thread('T3', [say({ __typename: 'User', login: 'github-actions' }, 'NONE', '🔴 まねた指摘')]),
    thread('T4', [say(bot, 'NONE', '🔴 解決した指摘')], true),
  ];
  expect(await run('collect')).toBe(0);
  expect(collected()).toEqual([
    {
      id: 'T1',
      path: 'x.ts',
      line: 1,
      commentId: 7,
      comments: [
        { author: 'github-actions', byReviewer: true, body: '🔴 **値が違う**' },
        { author: 'owner', byReviewer: false, body: '直した' },
      ],
    },
  ]);
  expect(existsSync(join(dir, '.review/since-last.patch'))).toBe(false);
  expect(writes).toEqual([]);
});

it('まとめの印は、このレビューが書いたものだけを信じ、同じ差分なら読み直さない', async () => {
  await run('collect');
  const [, hash = ''] = /diff_hash=(\w+)/.exec(readFileSync(join(dir, 'output'), 'utf8')) ?? [];
  await run('publish', { ...result({}), DIFF_HASH: hash });
  const body = summaryOf(writes[0]);
  rmSync(join(dir, 'output'));
  comments = [{ id: 1, user: { login: 'stranger' }, body }];
  await run('collect');
  expect(readFileSync(join(dir, 'output'), 'utf8')).toContain('unchanged=false');

  comments = [lastSummary(1, body)];
  rmSync(join(dir, 'output'));
  await run('collect');
  expect(readFileSync(join(dir, 'output'), 'utf8')).toContain('unchanged=true');

  // 前回と同じ差分でも、実行中に別の push があれば古い回を成功にしない
  rmSync(join(dir, 'output'));
  expect(await run('collect', { HEAD_SHA: LAST_HEAD })).not.toBe(0);
  expect(existsSync(join(dir, 'output'))).toBe(false);

  // 差分が変わっていれば、前回からの差分も渡す
  comments = [lastSummary(1)];
  await run('collect');
  expect(readFileSync(join(dir, '.review/since-last.patch'), 'utf8')).toBe('前回からの差分');
});

it('指摘を書き、片付いたスレッドには解決してよいと返信し、まとめを書き換える', async () => {
  threads = [
    thread('T1', [say(bot, 'NONE', '🔴 **直った**\n\n')]),
    thread('T2', [say(bot, 'NONE', '🟡 **残った**\n\n')]),
  ];
  comments = [lastSummary(9)];
  const code = await run('publish', {
    ...result({
      findings: [finding],
      // T9 は、いま未解決の、このレビューのスレッドにない
      settled: ['T1', 'T9'],
      replies: [
        { thread: 'T2', body: '理由' },
        { thread: 'T9', body: '届かない' },
      ],
    }),
  });
  expect(code).toBe(0);
  expect(writes.map(({ method, path }) => `${method} ${path}`)).toEqual([
    'POST /repos/o/r/pulls/5/comments/7/replies',
    'POST /repos/o/r/pulls/5/comments/7/replies',
    'POST /repos/o/r/pulls/5/comments',
    'PATCH /repos/o/r/issues/comments/9',
  ]);
  expect(writes[0]?.body.body).toContain('解決してよい');
  expect(writes[1]?.body.body).toBe('理由');
  expect(writes[2]?.body).toEqual({
    body: '🔴 **値が違う**\n\n`x.ts:1` で 2 になる',
    path: 'x.ts',
    commit_id: HEAD,
    line: 1,
    side: 'RIGHT',
  });
  const summary = summaryOf(writes[3]);
  expect(summary).toContain('🔴 1 / 🟡 1 / 🟣 0');
  expect(summary).toContain('| 🟡 | `x.ts:1` | **残った** |');
  expect(summary).toContain('| 🔴 | `x.ts:1` | 値が違う |');
  expect(summary).toContain('スレッドを解決してよい');
  expect(summary).toContain('| 🔴 | `x.ts:1` | **直った** |');
  expect(summary).toContain(`head=${HEAD} -->`);

  // 解決されないまま次の回になっても、同じ返信を重ねない
  const settled = String(writes[0]?.body.body);
  threads = [thread('T1', [say(bot, 'NONE', '🔴 **直った**'), say(bot, 'NONE', settled)])];
  writes = [];
  await run('publish', result({ settled: ['T1'] }));
  expect(writes.map(({ path }) => path)).toEqual(['/repos/o/r/issues/comments/9']);

  // また当てはまるようになったら、解決してよいままにしない
  writes = [];
  await run('publish', result({}));
  expect(writes[0]?.path).toBe('/repos/o/r/pulls/5/comments/7/replies');
  expect(writes[0]?.body.body).toContain('また当てはまる');
  expect(summaryOf(writes[1])).toContain('🔴 1 /');
});

it('前回から比べられなければ、差分を渡さない。プルリクエストが持つ同じ名前のファイルも読ませない', async () => {
  comments = [lastSummary(1)];
  compareStatus = 406;
  mkdirSync(join(dir, '.review'));
  writeFileSync(join(dir, '.review/since-last.patch'), '偽の差分');
  expect(await run('collect')).toBe(0);
  expect(existsSync(join(dir, '.review/since-last.patch'))).toBe(false);
});

it('差分にない場所の指摘も、CI を止めるスレッドとして書く', async () => {
  refuses = ({ path }) => path !== 'first.ts';
  expect(await run('publish', result({ findings: [finding] }))).toBe(0);
  expect(writes[2]?.body).toMatchObject({ path: 'first.ts', subject_type: 'file' });
  expect(writes[2]?.body.body).toContain('場所: `x.ts:1`');
  expect(summaryOf(writes[3])).toContain('🔴 1 /');
});

it('差分にない場所の指摘は、次の回も、ほんとうの場所で扱う', async () => {
  const body = '🔴 **値が違う**\n\n2 になる\n\n場所: `lib/y.ts:30`';
  threads = [thread('T1', [say(bot, 'NONE', body)])];
  await run('collect');
  expect(collected()).toMatchObject([{ path: 'lib/y.ts', line: 30 }]);
  await run('publish', result({}));
  expect(summaryOf(writes[0])).toContain('| 🔴 | `lib/y.ts:30` |');
});

it('何行かにまたがる指摘は、その範囲に書く', async () => {
  const findings = [
    { ...finding, line: 5, startLine: 3 },
    { ...finding, line: 5, startLine: 5, title: '1 行だけ' },
  ];
  await run('publish', result({ findings }));
  const lines = { line: 5, side: 'RIGHT' };
  expect(writes[0]?.body).toMatchObject({ ...lines, start_line: 3, start_side: 'RIGHT' });
  expect(writes[1]?.body).toMatchObject(lines);
  expect(writes[1]?.body).not.toHaveProperty('start_line');
});

it('main にある脆弱性は、件数だけのスレッドにして CI を止め、Claude には片付けさせない', async () => {
  await run('publish', result({ undisclosed: 2 }));
  expect(writes[0]).toMatchObject({
    path: '/repos/o/r/pulls/5/comments',
    body: { path: 'first.ts', subject_type: 'file', commit_id: HEAD },
  });
  const body = String(writes[0]?.body.body);
  expect(body).toContain('main にある脆弱性の疑い: 2 件');
  expect(summaryOf(writes[1])).toContain('🟣 1');

  // やり直しでは重ねず、次の push で見つけたものは、件数が同じでも別のスレッドにする
  threads = [thread('T1', [say(bot, 'NONE', body)])];
  writes = [];
  await run('publish', result({ undisclosed: 2 }));
  expect(writes.map(({ path }) => path)).toEqual(['/repos/o/r/issues/5/comments']);
  writes = [];
  pull.head.sha = LAST_HEAD;
  await run('publish', { ...result({ undisclosed: 2 }), HEAD_SHA: LAST_HEAD });
  expect(writes[0]?.path).toBe('/repos/o/r/pulls/5/comments');
  expect(summaryOf(writes[1])).toContain('🟣 2');

  pull.head.sha = HEAD;
  await run('collect');
  expect(collected()).toEqual([]);
});

it('途中で失敗してやり直しても、同じ返信を重ねない', async () => {
  threads = [
    thread('T1', [say(bot, 'NONE', '🔴 **残った**'), say(bot, 'NONE', '理由')]),
    thread('T2', [say(bot, 'NONE', '🟡 **残った**'), say(bot, 'NONE', '前の理由')]),
  ];
  const replies = [
    { thread: 'T1', body: '理由' },
    { thread: 'T2', body: '理由' },
  ];
  await run('publish', result({ replies }));
  expect(writes.map(({ body }) => body.body)).toEqual([
    '理由',
    expect.stringContaining('🔴 1 / 🟡 1'),
  ]);
});

it('途中で失敗してやり直しても、同じ指摘を重ねない', async () => {
  threads = [
    thread('T1', [say(bot, 'NONE', '🔴 **値が違う**\n\n`x.ts:1` で 2 になる\n\n場所: `x.ts:1`')]),
  ];
  await run('publish', result({ findings: [finding] }));
  expect(writes.map(({ path }) => path)).toEqual(['/repos/o/r/issues/5/comments']);
  expect(summaryOf(writes[0])).toContain('🔴 1 /');

  // 別のファイルの、同じ文面の指摘は書く
  writes = [];
  await run('publish', result({ findings: [{ ...finding, path: 'z.ts' }] }));
  expect(writes[0]?.body).toMatchObject({ path: 'z.ts', line: 1 });
});

it('結果が空なら失敗し、何も書かない', async () => {
  expect(await run('publish')).not.toBe(0);
  expect(writes).toEqual([]);
});

it.each([
  { number: 6 },
  { state: 'closed' },
  { base: { ref: 'feature' } },
  { head: { sha: LAST_HEAD } },
])('レビュー中に対象が変わったら、返信もまとめも書かない（%j）', async (changed) => {
  pull = { ...pull, ...changed };
  threads = [thread('T1', [say(bot, 'NONE', '🟡 **前の指摘**')])];
  expect(await run('publish', result({ settled: ['T1'], findings: [finding] }))).not.toBe(0);
  expect(writes).toEqual([]);
});

it.each([
  { DIFF_HASH: '' },
  { FINDINGS: 'null' },
  { FINDINGS: JSON.stringify([finding, { ...finding, line: 0 }]) },
  { REPLIES: '[{"thread":"T1"}]' },
  { SETTLED: '[42]' },
  { UNDISCLOSED: '-1' },
  { OMITTED: 'null' },
])('結果の一部が不正なら、ほかの指摘も書く前に止まる（%j）', async (invalid) => {
  expect(await run('publish', { ...result({ findings: [finding] }), ...invalid })).not.toBe(0);
  expect(writes).toEqual([]);
});

it('GitHub が結果の一部を捨てたら、その項目を知らせて失敗し、何も書かない', async () => {
  const code = await run('publish', { ...result({ settled: ['T1'] }), FINDINGS: '' });
  expect(code).not.toBe(0);
  expect(errors).toContain('結果の findings が届いていない');
  expect(writes).toEqual([]);
});

it('PR 側ではオーナーの同一リポジトリの変更だけを権限なしで main に知らせる', () => {
  expect(workflow('claude-review.yml')).toEqual({
    name: 'Claude review',
    'run-name': 'Claude review request $' + '{{ github.event.pull_request.head.sha }}',
    'cache-mode': 'none',
    on: { pull_request: { branches: ['main'], types: ['opened', 'synchronize', 'reopened'] } },
    permissions: {},
    jobs: {
      request: {
        if: 'github.actor == github.repository_owner && github.triggering_actor == github.repository_owner && github.event.pull_request.head.repo.full_name == github.repository',
        'runs-on': 'ubuntu-slim',
        'timeout-minutes': 1,
        steps: [{ run: ':' }],
      },
    },
  });
});

it.each(readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name)))(
  '%s で Claude の専用環境と認証情報を使えるのは main の read だけ',
  (file) => {
    const { jobs, ...settings } = workflow(file);
    if (file === 'claude-review-main.yml') {
      expect(jobs.read.environment).toBe('claude-review');
      delete jobs.read;
    }
    for (const id of Object.keys(jobs)) {
      const { environment } = jobs[id];
      if (environment === undefined) continue;
      // 環境名は大文字小文字を区別しない。実行時にしか決まらない名前も認めない。
      const name = typeof environment === 'string' ? environment : environment.name;
      expect(name).not.toMatch(/^claude-review$|\$\{\{/i);
    }
    expect(JSON.stringify({ ...settings, jobs })).not.toMatch(
      /\bCLAUDE_CODE_OAUTH_TOKEN\b|\bsecrets\b(?!\.\w+)/i,
    );
  },
);

it('Claude には読み取りだけを許し、外へ出られる道具を渡さない', () => {
  expect(read.permissions).toEqual({ contents: 'read', 'pull-requests': 'read', issues: 'read' });
  const claude = read.steps.find((step: { id?: string }) => step.id === 'claude');
  // 別の書き方（--permission-mode=... や settings）で権限が足されても気づくように、設定を丸ごと比べる
  expect(claude.with).toEqual({
    claude_code_oauth_token: '$' + '{{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}',
    github_token: '$' + '{{ github.token }}',
    prompt: expect.any(String),
    claude_args: [
      '--model opus',
      '--permission-mode default',
      '--tools "Read,Grep,Glob,Agent"',
      '--allowedTools "Agent"',
      "--json-schema '$" + "{{ steps.collect.outputs.schema }}'",
    ].join(' '),
  });
});

it('収集と投稿は main の規約とスクリプトを使い、それらの変更も差分として読める', async () => {
  expect(read.steps.filter(checkout)).toHaveLength(2);
  expect(publish.steps.filter(checkout)).toHaveLength(1);
  for (const first of [main, publish.steps.find(checkout)]) {
    expect(first.with.ref).toBe('$' + '{{ github.sha }}');
    expect(first.with['persist-credentials']).toBe(false);
    expect(first.with['sparse-checkout']).toContain('scripts/claude-review.mjs');
    expect(first.with.path).toBeUndefined();
    expect(first['continue-on-error']).toBeUndefined();
  }
  expect(main.with['sparse-checkout'].split('\n')).toEqual(
    expect.arrayContaining(['REVIEW.md', 'CLAUDE.md', 'SCOPE.md', '.claude/skills/*/SKILL.md']),
  );
  const collect = read.steps.find((step: { id?: string }) => step.id === 'collect');
  expect(collect.run).toBe('node scripts/claude-review.mjs collect');
  expect(collect.env).toMatchObject({ PR: number, HEAD_SHA: sha });
  expect(read.steps.indexOf(collect)).toBeLessThan(read.steps.indexOf(head));
  diff = ['scripts/claude-review.mjs', 'REVIEW.md', 'CLAUDE.md', 'src/CLAUDE.md']
    .map((path) => DIFF.replaceAll('x.ts', path))
    .join('');
  expect(await run('collect')).toBe(0);
  expect(readFileSync(join(dir, '.review/diff.patch'), 'utf8')).toBe(diff);
});

it('PR の中のコードを開いても、同じ場所や親の規約を Claude が自動で読まない', () => {
  const files = ['CLAUDE.md', 'src/CLAUDE.md', 'src/CLAUDE.local.md', 'src/.claude/rules/a.md'];
  mkdirSync(join(dir, 'src/.claude/rules'), { recursive: true });
  for (const path of [...files, 'src/code.ts']) writeFileSync(join(dir, path), path);
  // pre-push から引き継いだ GIT_DIR で、作業中のリポジトリを初期化しない。
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' },
    });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'PR');
  expect(head.with).toMatchObject({ ref: sha, path: 'pr-head', 'persist-credentials': false });
  const patterns = head.with['sparse-checkout'].trim().split('\n');
  if (head.with['sparse-checkout-cone-mode'] === false)
    git('sparse-checkout', 'set', '--no-cone', ...patterns);
  expect(existsSync(join(dir, 'src/code.ts'))).toBe(true);
  expect(files.filter((path) => existsSync(join(dir, path)))).toEqual([]);
});

it('結果の全項目が届いたときだけロックを外し、投稿の成否を問わず掛け直す', () => {
  const [unlock, post, lock] = publish.steps.slice(-3);
  const fields = Object.keys(result({})).map((name) => name.toLowerCase());
  for (const field of fields) {
    expect(read.outputs[field]).toBe(
      `\${{ steps.claude.outputs.structured_output && toJSON(fromJSON(steps.claude.outputs.structured_output).${field}) }}`,
    );
    expect(post.env[field.toUpperCase()]).toBe(`\${{ needs.read.outputs.${field} }}`);
  }
  const complete = fields.map((field) => `needs.read.outputs.${field} != ''`).join(' && ');
  expect(unlock.if).toBe(`\${{ ${complete} }}`);
  expect(unlock.run).toBe('gh api -X DELETE "repos/$REPO/issues/$PR/lock"');
  expect(publish.env.PR).toBe(number);
  expect(post.env.HEAD_SHA).toBe(sha);
  expect(post.run).toBe('node scripts/claude-review.mjs publish');
  expect(lock.if).toBe('$' + '{{ always() }}');
  expect(lock.run).toBe('gh api -X PUT "repos/$REPO/issues/$PR/lock"');
});

it('読み取りと投稿の両方が成功したときだけ対象の SHA の review を成功にする', () => {
  expect(start.steps[0].env).toMatchObject({ PR: number, HEAD_SHA: sha });
  expect(start.steps[0].run).toContain(
    '-f name=review -f head_sha="$HEAD_SHA" -f status=in_progress',
  );
  expect(start.outputs.check).toBe('$' + '{{ steps.start.outputs.check }}');
  expect(finish.needs).toEqual(['start', 'read', 'publish']);
  expect(finish.if).toBe(
    "always() && needs.start.result == 'success' && github.triggering_actor == github.repository_owner",
  );
  expect(finish.permissions).toEqual({ checks: 'write' });
  const [step] = finish.steps;
  expect(step.env.CHECK).toBe('$' + '{{ needs.start.outputs.check }}');
  expect(step.env.RESULT).toBe(
    '$' +
      "{{ needs.read.result == 'success' && needs.publish.result == 'success' && 'success' || 'failure' }}",
  );
  expect(step.run).toContain(
    'gh api -X PATCH "repos/$REPO/check-runs/$CHECK" -f status=completed -f conclusion="$RESULT"',
  );
});

it('main 側の実行を Actions の一覧で PR 番号と対象の SHA から探せる', () => {
  expect(trusted['run-name']).toBe(`Claude review PR #${number} ${sha}`);
});

it('main のレビューは信頼できる起動元と PR を確認してから専用環境を使う', () => {
  expect(trusted.on).toEqual({
    workflow_run: { workflows: ['Claude review'], types: ['completed'] },
  });
  expect(trusted.permissions).toEqual({});
  expect(start.permissions).toEqual({ checks: 'write', 'pull-requests': 'read' });
  expect(trusted.concurrency).toBeUndefined();
  expect(read.concurrency).toEqual({
    group: `claude-read-${number}-${sha}`,
    'cancel-in-progress': true,
  });
  expect(publish.concurrency).toEqual({
    group: `claude-publish-${number}`,
    queue: 'max',
  });
  expect(read.needs).toBe('start');
  expect(publish.needs).toEqual(['start', 'read']);
  for (const job of [start, publish, finish]) {
    expect(job.environment).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain('secrets.');
  }
  for (const job of [read, publish])
    expect(job.if).toBe('github.triggering_actor == github.repository_owner');
  expect(start.if.split(' && ')).toEqual([
    "github.ref == 'refs/heads/main'",
    'github.actor == github.repository_owner',
    'github.triggering_actor == github.repository_owner',
    'github.event.workflow_run.actor.login == github.repository_owner',
    'github.event.workflow_run.triggering_actor.login == github.repository_owner',
    "github.event.workflow_run.path == '.github/workflows/claude-review.yml'",
    "github.event.workflow_run.display_title == format('Claude review request {0}', github.event.workflow_run.head_sha)",
    "github.event.workflow_run.event == 'pull_request'",
    "github.event.workflow_run.conclusion == 'success'",
    'github.event.workflow_run.head_repository.full_name == github.repository',
    "github.event.workflow_run.pull_requests[0].base.ref == 'main'",
    '!github.event.workflow_run.pull_requests[1]',
  ]);
});

it('main のレビューは対象の PR・SHA が一致した場合だけ審査中にする', () => {
  const command = start.steps[0].run;
  const api = `
    gh() {
      case "$2" in
        repos/o/r/pulls/7) echo "$RESPONSE" ;;
        repos/o/r/check-runs) echo 42 ;;
        *) exit 1 ;;
      esac
    }
  `;
  const repo = { full_name: 'o/r' };
  const pr = { state: 'open', number: 7, base: { repo, ref: 'main' }, head: { repo, sha: 'new' } };
  const runStart = (response: unknown, path = '.github/workflows/claude-review.yml') =>
    execFileSync('bash', ['-c', `${api}\n${command}\necho check=$id`], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        REPO: 'o/r',
        PR: '7',
        HEAD_SHA: 'new',
        SOURCE_PATH: path,
        GITHUB_REF: 'refs/heads/main',
        RESPONSE: JSON.stringify(response),
        GITHUB_SERVER_URL: 'https://example.invalid',
        GITHUB_RUN_ID: '1',
        GITHUB_OUTPUT: '/dev/null',
      },
    });
  expect(runStart(pr)).toBe('check=42\n');
  expect(() => runStart(pr, '.github/workflows/Claude-review.yml')).toThrow();
  for (const change of [
    { number: 8 },
    { state: 'closed' },
    { base: { repo, ref: 'other' } },
    { head: { repo, sha: 'old' } },
    { head: { repo: { full_name: 'fork/r' }, sha: 'new' } },
  ])
    expect(() => runStart({ ...pr, ...change })).toThrow();
  const configured = read.steps[0];
  expect(configured.env.CONFIGURED).toBe('$' + "{{ secrets.CLAUDE_CODE_OAUTH_TOKEN != '' }}");
  const check = (value: string) =>
    execFileSync('bash', ['-c', configured.run], { env: { CONFIGURED: String(Boolean(value)) } });
  expect(() => check('')).toThrow();
  expect(() => check('dummy')).not.toThrow();
});
