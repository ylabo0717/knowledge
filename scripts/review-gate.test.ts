import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const gate = join(import.meta.dirname, 'review-gate.mjs');

// push の前のフックから走ると、git が GIT_DIR などを渡してくる。使い捨てのリポジトリだけを見せるために除く
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
);

let dir: string;
let repo: string;

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: 'pipe' }).trim();

const write = (path: string, content: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};

const commit = (path: string, content: string) => {
  write(path, content);
  git('add', '-A');
  git('commit', '-m', path);
};

/** 出ているプルリクエストの数を返す偽の gh を置く。'fail' なら問い合わせに失敗する */
const fakeGh = (openPulls: number | 'fail') => {
  const path = join(dir, 'bin', 'gh');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    openPulls === 'fail' ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\necho ${openPulls}\n`,
  );
  chmodSync(path, 0o755);
};

const run = (args: string[], input = '', extraEnv: Record<string, string> = {}) =>
  spawnSync(process.execPath, [gate, ...args], {
    cwd: repo,
    input,
    encoding: 'utf8',
    env: {
      ...env,
      CLAUDECODE: '1',
      CODEX_THREAD_ID: '',
      CODEX_SESSION_ID: '',
      PATH: `${join(dir, 'bin')}${delimiter}${env.PATH}`,
      ...extraEnv,
    },
  });

/** git が pre-push に渡すのと同じ形で、作業中のブランチの push を確かめる */
const push = (extraEnv?: Record<string, string>) =>
  run(
    ['check'],
    `refs/heads/work ${git('rev-parse', 'HEAD')} refs/heads/work ${'0'.repeat(40)}\n`,
    extraEnv,
  );

/** 見直しの結果をファイルに書いて記録する */
const record = (name: string, report: string) => {
  const path = join(dir, 'report.md');
  writeFileSync(path, report);
  return run(['record', name, path]);
};

/** main から変えたファイルのすべてに、コミットと見直しごとに違う結果を書いて記録する */
const review = (name: string) => {
  const commitId = git('rev-parse', 'HEAD');
  const files = git('diff', '--name-only', '--no-renames', '-z', 'origin/main', 'HEAD').split('\0');
  return record(
    name,
    [...files, '全体']
      .map((file) => {
        const seen = `${commitId} を ${name} で見た結果`;
        return `- ${file}: ${['research', 'manual', 'formal-verification', 'design'].includes(name) ? `対象外（${seen}）` : seen}\n`;
      })
      .join(''),
  );
};

const CODE_REVIEWS = [
  'research',
  'manual',
  'simplify',
  'formal-verification',
  'code-review',
  'security-review',
];

/** コードの見直しをすべて記録する */
const recordCodeReviews = () => {
  for (const name of CODE_REVIEWS) expect(review(name).status).toBe(0);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'review-gate-'));
  repo = join(dir, 'repo');
  mkdirSync(repo);
  git('init', '-b', 'main');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  commit('a.ts', 'export const a = 1;\n');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-c', 'work');
  fakeGh(0);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('レビューを記録していないコードの push を止め、やることを伝える', () => {
  commit('a.ts', 'export const a = 2;\n');
  const result = push();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('コードを整理した記録がない');
  expect(result.stderr).toContain('コードレビューの記録がない');
  expect(result.stderr).toContain('セキュリティレビューの記録がない');
  expect(result.stderr).toContain('記録し直すこと');
});

it('記録したあとは push できる', () => {
  commit('a.ts', 'export const a = 2;\n');
  recordCodeReviews();
  expect(push().status).toBe(0);
});

it.each([
  ['simplify', 'コードを整理した記録がない'],
  ['code-review', 'コードレビューの記録がない'],
  ['security-review', 'セキュリティレビューの記録がない'],
])('/%s だけを記録したら、ほかの見直しだけを求める', (done, notAsked) => {
  commit('a.ts', 'export const a = 2;\n');
  review(done);
  const result = push();
  expect(result.status).toBe(1);
  expect(result.stderr.match(/記録がない/g)).toHaveLength(2);
  expect(result.stderr).not.toContain(notAsked);
});

it('記録したあとにコードが変わったら、もう一度止める', () => {
  commit('a.ts', 'export const a = 2;\n');
  recordCodeReviews();
  commit('a.ts', 'export const a = 3;\n');
  expect(push().status).toBe(1);
});

it('main を取り込んだだけで自分の変更が同じなら、記録は有効のまま', () => {
  commit('a.ts', 'export const a = 2;\n');
  recordCodeReviews();
  git('switch', 'main');
  commit('b.ts', 'export const b = 1;\n');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', 'work');
  git('merge', '--no-edit', 'main');
  expect(push().status).toBe(0);
});

it('コミットしていない変更があれば記録しない', () => {
  commit('a.ts', 'export const a = 2;\n');
  write('a.ts', 'export const a = 3;\n');
  expect(record('security-review', '- a.ts: 入力を扱わない\n').status).toBe(1);
  expect(push().status).toBe(1);
});

it('文書だけの変更は止めない', () => {
  commit('README.md', '説明\n');
  commit('docs/figure.svg', '<svg/>\n');
  expect(push().status).toBe(0);
});

it('文書をコードに変える名前の変更は止める', () => {
  git('switch', 'main');
  commit('docs/tool.ts', 'export const tool = 1;\n');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-C', 'work');
  mkdirSync(join(repo, 'src'));
  git('mv', 'docs/tool.ts', 'src/tool.ts');
  git('commit', '-m', 'move');
  expect(push().status).toBe(1);
});

it('プルリクエストがもう出ているブランチへの続きの push は止めない', () => {
  commit('a.ts', 'export const a = 2;\n');
  fakeGh(1);
  expect(push().status).toBe(0);
});

it('プルリクエストの有無がわからないときは止める', () => {
  commit('a.ts', 'export const a = 2;\n');
  fakeGh('fail');
  expect(push().status).toBe(1);
});

it.each(['CODEX_THREAD_ID', 'CODEX_SESSION_ID'])(
  'Codex（%s）は記録がそろうまで push を止める',
  (key) => {
    const codex = { CLAUDECODE: '', [key]: 'test' };
    commit('a.ts', 'export const a = 2;\n');
    const result = push(codex);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('AGENTS.md');
    expect(result.stderr).toContain('code-review');
    recordCodeReviews();
    expect(push(codex).status).toBe(0);
    fakeGh(1);
    commit('a.ts', 'export const a = 3;\n');
    expect(push(codex).status).toBe(1);
  },
);

it('人が手で行う push とブランチの削除は止めない', () => {
  commit('a.ts', 'export const a = 2;\n');
  expect(push({ CLAUDECODE: '', CODEX_HOME: '/home/test/.codex' }).status).toBe(0);
  expect(
    run(['check'], `(delete) ${'0'.repeat(40)} refs/heads/work ${git('rev-parse', 'HEAD')}\n`)
      .status,
  ).toBe(0);
});

it('送り元の式に空白があっても止める', () => {
  commit('a.ts', 'export const a = 2;\n');
  const line = `HEAD^{/some msg} ${git('rev-parse', 'HEAD')} refs/heads/work ${'0'.repeat(40)}\n`;
  expect(run(['check'], line).status).toBe(1);
});

it('何のレビューの記録かを書かなければ記録しない', () => {
  commit('a.ts', 'export const a = 2;\n');
  expect(run(['record']).status).toBe(2);
  expect(push().status).toBe(1);
});

it('結果を渡さなければ記録せず、結果を書くファイルを伝える', () => {
  commit('a.ts', 'export const a = 2;\n');
  commit('b.ts', 'export const b = 2;\n');
  const result = run(['record', 'simplify']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('- a.ts\n- b.ts');
  expect(push().stderr).toContain('コードを整理した記録がない');
});

it.each([
  ['書いていないファイルがある', '- a.ts: 重なりはない\n'],
  ['ファイルの名前だけ', '- a.ts: 重なりはない\n- b.ts\n'],
  ['結果が空', '- a.ts: 重なりはない\n- b.ts:  \n'],
  ['名前が途中まで同じ別のファイル', '- a.ts: 重なりはない\n- b.tsx: 重なりはない\n'],
])('%sなら記録しない', (_, report) => {
  commit('a.ts', 'export const a = 2;\n');
  commit('b.ts', 'export const b = 2;\n');
  const result = record('simplify', report);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('- b.ts');
  expect(result.stderr).not.toContain('- a.ts');
});

it('ほかの見直しに使った結果では記録しない', () => {
  commit('a.ts', 'export const a = 2;\n');
  expect(record('simplify', '- a.ts: 問題なし\n').status).toBe(0);
  const result = record('code-review', '- `a.ts`： 問題なし\n');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('- a.ts');
  expect(record('code-review', '- a.ts: 呼び出し元を確かめた\n').status).toBe(0);
});

it('直したあとの記録では、直したファイルの結果だけを求める', () => {
  commit('a.ts', 'export const a = 2;\n');
  commit('b.ts', 'export const b = 2;\n');
  expect(review('simplify').status).toBe(0);
  commit('b.ts', 'export const b = 3;\n');
  const result = run(['record', 'simplify']);
  expect(result.stderr).toContain('- b.ts');
  expect(result.stderr).not.toContain('- a.ts');
  expect(record('simplify', '- b.ts: 値だけを直した\n').status).toBe(0);
  expect(push().stderr).not.toContain('コードを整理した記録がない');
});

it('同じフォルダーのファイルは、フォルダーの 1 行にまとめられる。下のフォルダーは含めない', () => {
  commit('images/ノート 1.png', '1');
  commit('images/2.png', '2');
  commit('images/sub/3.png', '3');
  const result = record('simplify', '- images/: 画像を足しただけ\n');
  expect(result.status).toBe(1);
  expect(result.stderr.match(/^- .+$/gm)).toEqual(['- images/sub/3.png']);
});

it('記録した結果を、いまの変更の分だけ見直しごとに出す', () => {
  commit('a.ts', 'export const a = 2;\n');
  commit('b.ts', 'export const b = 2;\n');
  record('simplify', '- a.ts: 重なりはない\n- b.ts: 長い\n');
  commit('b.ts', 'export const b = 3;\n');
  record('simplify', '- b.ts: 短くした\n');
  record('security-review', '- ./: 入力を扱わない\n');
  expect(run(['results']).stdout).toBe(
    '### /simplify\n\n- a.ts: 重なりはない\n- b.ts: 短くした\n\n### /security-review\n\n- ./: 入力を扱わない\n\n',
  );
});

it('ファイルをリンクに変えても、ほかのファイルの記録とずれない', () => {
  rmSync(join(repo, 'a.ts'));
  symlinkSync('b.ts', join(repo, 'a.ts'));
  commit('b.ts', 'export const b = 2;\n');
  expect(record('simplify', '- a.ts: リンクにした\n').stderr.match(/^- .+$/gm)).toEqual(['- b.ts']);
});

it('見直したファイルの変更を取り消したら、残りの全体の結果を求める', () => {
  commit('b.ts', 'export const b = 2;\n');
  commit('a.ts', 'export const a = 2;\n');
  recordCodeReviews();
  commit('a.ts', 'export const a = 1;\n');
  expect(push().status).toBe(1);
  expect(run(['record', 'simplify']).stderr.match(/^- .+$/gm)).toEqual(['- 全体']);
  expect(record('simplify', '- ./: 値だけ\n').status).toBe(1);
  expect(record('simplify', '- 全体: b.ts は a.ts を使わない\n').status).toBe(0);
  expect(push().stderr).not.toContain('コードを整理した記録がない');
  expect(run(['results']).stdout).toContain('- 全体: b.ts は a.ts を使わない');
});

it('直したファイルに、直す前の結果を使い回しても記録しない', () => {
  commit('a.ts', 'export const a = 2;\n');
  expect(record('simplify', '- a.ts: 重なりはない\n').status).toBe(0);
  commit('a.ts', 'export const a = 3;\n');
  expect(record('simplify', '- a.ts: 重なりはない\n').status).toBe(1);
});

it('フォルダーの行があっても、ファイルの行の結果を残す', () => {
  commit('s/a.ts', '1');
  commit('s/b.ts', '1');
  record('simplify', '- s/: 値だけ\n- s/a.ts: 名前を変えた\n');
  expect(run(['results']).stdout).toContain('- s/a.ts: 名前を変えた\n- s/: 値だけ');
});

it('記録のないファイルがあれば、結果を出すときに伝える', () => {
  commit('a.ts', 'export const a = 2;\n');
  review('simplify');
  const result = run(['results']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('/code-review の記録がありません: a.ts');
  expect(result.stderr).not.toContain('/simplify');
});

it.each(['- 画像/メモ：1: a.png: 足しただけ\n', '- `画像/メモ：1: a.png`： 足しただけ\n'])(
  '名前にコロンがあるファイルの結果も読む（%s）',
  (report) => {
    commit('画像/メモ：1: a.png', '1');
    expect(record('simplify', report).status).toBe(0);
    expect(run(['results']).stdout).toContain('- 画像/メモ：1: a.png: 足しただけ');
  },
);

it('改行が CRLF の結果も読む', () => {
  commit('a.ts', 'export const a = 2;\n');
  expect(record('simplify', '- a.ts: 重なりはない\r\n').status).toBe(0);
});

it('中身に差分の見出しと同じ文字があっても、ほかのファイルの名前とずれない', () => {
  commit('a.ts', 'x\rdiff --git a/q b/q\n');
  commit('b.ts', 'export const b = 2;\n');
  expect(run(['record', 'simplify']).stderr.match(/^- .+$/gm)).toEqual(['- a.ts', '- b.ts']);
});

it('記録のファイルが壊れていたら、記録がないものとして扱い、記録し直せる', () => {
  commit('a.ts', 'export const a = 2;\n');
  writeFileSync(join(repo, '.git/simplify-reviewed.jsonl'), '{"print":"');
  expect(push().stderr).toContain('コードを整理した記録がない');
  expect(review('simplify').status).toBe(0);
  expect(push().stderr).not.toContain('コードを整理した記録がない');
});

it('結果のファイルを読めなければ記録しない', () => {
  commit('a.ts', 'export const a = 2;\n');
  expect(run(['record', 'simplify', join(dir, 'なし.md')]).status).toBe(1);
});

const JA = 'apps/web/messages/ja.json';

it('画面の文章を足したら、コードのレビューとは別に /yomiyasu での見直しも求める', () => {
  commit(JA, '{\n  "save": "保存する"\n}\n');
  recordCodeReviews();
  const result = push();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('文章を見直した記録がない');
  expect(result.stderr).not.toContain('セキュリティレビューの記録がない');
  review('yomiyasu');
  expect(push().status).toBe(0);
});

it('「使い方」の日本語の本文だけを変えたときも、/yomiyasu での見直しを求める', () => {
  commit('packages/manual/pages/en/edit-image.md', '![Blur an image](/manual/en/blur.webp)\n');
  // 太字で始まる行を、コードのコメントと取り違えない
  const ja = '![画像をぼかす](/manual/ja/blur.webp)\n**変更を反映** を押します。\n';
  commit('packages/manual/pages/ja/edit-image.md', ja);
  expect(run(['wording']).stdout).toBe(ja);
  const result = push();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('文章を見直した記録がない');
  review('yomiyasu');
  expect(push().status).toBe(0);
});

it('製品を変えて、調べた記録がなければ、push を止めてスキルを案内する', () => {
  commit('apps/web/lib/x.ts', 'export const x = 1;\n');
  const result = push();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('調査の記録がない');
  expect(result.stderr).toContain('.claude/skills/research/SKILL.md');
});

/** 変更全体に 1 つ書く記録が、まだ要るか */
const wholeNeeded = (name: string) =>
  run(['results']).stderr.includes(`/${name} の記録がありません: 全体`);

it.each([
  '調査（サービス 4、OSS 2、UX の調査 3。公開のボタンを上に残す形を取り入れた）',
  '調査（サービス 0、OSS 2、UX の調査 1。軽い改善で調べる下限）',
  '対象外（日付の表示の不具合を直しただけ）',
])('調査の結果「%s」は、ファイルがいくつでも 1 つ書けばよい', (result) => {
  commit('apps/web/lib/x.ts', 'export const x = 1;\n');
  commit('packages/core/src/y.ts', 'export const y = 1;\n');
  expect(record('research', `- 全体: ${result}\n`).status).toBe(0);
  const { stdout, stderr } = run(['results']);
  expect(stdout).toContain(`### /research\n\n- 全体: ${result}`);
  expect(stderr).not.toContain('/research の記録がありません');
});

it.each([
  '問題なし',
  '対象外（）',
  '調査（人気のサービスを調べた）',
  '調査（サービス 4、OSS 2、UX の調査 3。）',
  '調査（サービス 1、OSS 0、UX の調査 1。ボタンを上に置いた）',
  '調査（サービス 4、OSS 2、UX の調査 0。ボタンを上に置いた）',
])('調査の結果「%s」は記録せず、書き方を伝える', (result) => {
  commit('apps/web/lib/x.ts', 'export const x = 1;\n');
  const refused = record('research', `- 全体: ${result}\n`);
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain('UX の調査 <数>');
  expect(wholeNeeded('research')).toBe(true);
});

it('調査の結果は、コードを直したあとも、ほかの見直しでも、同じ文のまま使える', () => {
  const result = '- 全体: 対象外（日付の表示の不具合を直しただけ）\n';
  commit('apps/web/lib/x.ts', 'export const x = 1;\n');
  expect(record('research', result).status).toBe(0);
  commit('apps/web/lib/x.ts', 'export const x = 2;\n');
  expect(wholeNeeded('research')).toBe(true);
  expect(record('research', result).status).toBe(0);
  expect(record('manual', result).status).toBe(0);
});

const PAGE = 'packages/manual/pages/ja/edit-image.md';

it('製品を変えて「使い方」を直していなければ、push を止める', () => {
  commit('apps/web/lib/x.ts', 'export const x = 1;\n');
  const result = push();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('「使い方」を書いていない');
});

it.each(['問題なし', '対象外（）'])('「使い方」に書かない理由「%s」は記録しない', (reason) => {
  commit('apps/web/lib/x.ts', 'export const x = 1;\n');
  expect(record('manual', `- 全体: ${reason}\n`).status).toBe(1);
  expect(wholeNeeded('manual')).toBe(true);
});

it('「使い方」に書かない理由は、ファイルがいくつでも 1 つ書けばよく、製品を変えたら書き直す', () => {
  commit('apps/web/lib/x.ts', 'export const x = 1;\n');
  commit('packages/core/src/y.ts', 'export const y = 1;\n');
  expect(record('manual', '- 全体: 対象外（内部の整理だけ）\n').status).toBe(0);
  const { stdout, stderr } = run(['results']);
  expect(stdout).toContain('- 全体: 対象外（内部の整理だけ）');
  expect(stderr).not.toContain('/manual の記録がありません');
  commit('apps/web/lib/x.ts', 'export const x = 2;\n');
  expect(wholeNeeded('manual')).toBe(true);
});

it('「使い方」の写真だけを撮り直したときも、記録は要らない', () => {
  commit('apps/web/app/x.tsx', 'export const x = 1;\n');
  commit('packages/manual/images/ja/edit.png', '1');
  expect(wholeNeeded('manual')).toBe(false);
});

it('「使い方」も一緒に直したら記録は要らず、ページを消しただけなら求める', () => {
  commit(PAGE, '# 画像を編集する\n');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  commit('apps/web/lib/x.ts', 'export const x = 1;\n');
  commit(PAGE, '# 画像を編集する\n\n**ぼかし** を押します。\n');
  expect(wholeNeeded('manual')).toBe(false);
  git('rm', PAGE);
  git('commit', '-m', 'remove');
  expect(wholeNeeded('manual')).toBe(true);
});

it.each([
  { path: 'apps/web/lib/x.test.ts', manual: false, research: false },
  { path: 'docs/x.md', manual: false, research: false },
  { path: 'scripts/x.mjs', manual: false, research: false },
  { path: 'apps/web/app/globals.css', manual: false, research: true },
  { path: 'plugins/knowledge/skills/write/SKILL.md', manual: true, research: true },
  { path: JA, manual: true, research: true },
])('$path を変えたとき、「使い方」と調査の記録を求めるか', ({ path, manual, research }) => {
  commit(path, '{\n  "save": "保存する"\n}\n');
  expect({ manual: wholeNeeded('manual'), research: wholeNeeded('research') }).toEqual({
    manual,
    research,
  });
});

it('文章を見直しただけでは、コードのレビューの記録にならない', () => {
  commit(JA, '{\n  "save": "保存する"\n}\n');
  review('yomiyasu');
  const result = push();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('コードを整理した記録がない');
  expect(result.stderr).toContain('コードレビューの記録がない');
  expect(result.stderr).toContain('セキュリティレビューの記録がない');
  expect(result.stderr).not.toContain('文章を見直した記録がない');
});

it('見直したあとに文章を変えたら、もう一度見直しを求める', () => {
  commit(JA, '{\n  "save": "保存する"\n}\n');
  review('yomiyasu');
  commit(JA, '{\n  "save": "保存"\n}\n');
  recordCodeReviews();
  expect(push().status).toBe(1);
});

it('見直したあとに文章のほかのコードを変えても、見直しの記録は有効のまま', () => {
  commit(JA, '{\n  "save": "保存する"\n}\n');
  review('yomiyasu');
  commit('a.ts', 'export const a = 2;\n');
  recordCodeReviews();
  expect(push().status).toBe(0);
});

it('メールの文面を足したら見直しを求め、コメントとテストの日本語では求めない', () => {
  commit('packages/core/src/mail.test.ts', "expect(subject).toBe('件名');\n");
  commit('packages/core/src/mail.ts', '/** 件名 */\n// 件名\nexport const a = 1; // 件名\n');
  recordCodeReviews();
  expect(push().status).toBe(0);
  commit('packages/core/src/mail.ts', "export const subject = 'ログインコード';\n");
  recordCodeReviews();
  expect(push().status).toBe(1);
});

it('文章を消しただけなら見直しを求めない', () => {
  git('switch', 'main');
  commit(JA, '{\n  "a": "消す",\n  "b": "残す"\n}\n');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-C', 'work');
  commit(JA, '{\n  "b": "残す"\n}\n');
  recordCodeReviews();
  expect(push().status).toBe(0);
});

it('最後の項目を消して前の行のカンマが消えても、見直しを求めない', () => {
  git('switch', 'main');
  commit(JA, '{\n  "a": "残す",\n  "b": "消す"\n}\n');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-C', 'work');
  commit(JA, '{\n  "a": "残す"\n}\n');
  expect(run(['wording']).stdout).toBe('');
});

it('ほかの場所から消した文と同じ文に変えても、見直しを求める', () => {
  const words = (first: string, second: string) =>
    `{\n  "A": {\n${first}    "x": "閉じる"\n  },\n  "B": {\n    "cancel": "${second}"\n  }\n}\n`;
  git('switch', 'main');
  commit(JA, words('    "cancel": "キャンセル",\n', '添付を取り消す'));
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-C', 'work');
  commit(JA, words('', 'キャンセル'));
  expect(run(['wording']).stdout).toBe('"cancel": "キャンセル"\n');
});

it('消した文と同じ文を 2 つ足したら、増えた 1 つの見直しを求める', () => {
  git('switch', 'main');
  commit(JA, '{\n  "x": "保存",\n  "n": 1\n}\n');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-C', 'work');
  commit(JA, '{\n  "x": "保存"\n  "x": "保存"\n  "n": 1\n}\n');
  expect(run(['wording']).stdout).toBe('"x": "保存"\n');
});

it.each(['{a}、{b}', '「{a}」', '{a} → {b}', '{a}…', '{a}――{b}', 'ー'])(
  '記号だけの文 %s も見直す',
  (text) => {
    commit(JA, `{\n  "text": "${text}"\n}\n`);
    expect(run(['wording']).stdout).toBe(`"text": "${text}"\n`);
  },
);

it('英語の文と、例外の文・設計の検査・ベンチマークの日本語は見直さない', () => {
  commit(
    'packages/core/src/mail.ts',
    "export const text = 'Owner’s “Approve” (Mon – Sun) — read';\n",
  );
  commit('packages/core/src/a.ts', "throw new Error('例外の文');\n");
  commit('packages/core/src/verification/v.ts', "export const label = '検査';\n");
  commit('packages/core/src/x.bench.ts', "bench('計測');\n");
  expect(run(['wording']).stdout).toBe('');
});

it('API が返すエラーの文と、投稿された HTML に足す知らせも見直す', () => {
  commit('apps/api/src/files.ts', "const problem = { message: 'ファイルが見つかりません' };\n");
  commit('apps/api/src/html-frame.ts', "export const notice = '画面に出る知らせ';\n");
  expect(run(['wording']).stdout).toBe(
    "const problem = { message: 'ファイルが見つかりません' };\nexport const notice = '画面に出る知らせ';\n",
  );
});

it('API のログと、AI エージェントへの案内と、仕様書の日本語は見直さない', () => {
  commit('apps/api/src/app.ts', "logger.error('想定外のエラー', { error });\n");
  commit('apps/api/src/mcp.ts', "export const instructions = 'ツールの案内';\n");
  commit('apps/api/src/openapi.ts', "export const DESCRIPTION = '仕様の説明';\n");
  expect(run(['wording']).stdout).toBe('');
});

it('見直す文章として、足した文と変えた文だけを出す', () => {
  git('switch', 'main');
  commit(JA, '{\n  "a": "前からある文",\n  "b": "前の文"\n}\n');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-C', 'work');
  commit(JA, '{\n  "a": "前からある文",\n  "b": "変えた文"\n}\n');
  expect(run(['wording']).stdout).toBe('"b": "変えた文"\n');
});

const LOGIC = 'packages/core/src/a.ts';
const ORACLE = "oracleProperty({ owns: ['src/a.ts#f'] });\n";

it('製品のコードを変えたら、ほかの見直しとは別に形式検証の記録も求める', () => {
  commit(LOGIC, 'export const a = 2;\n');
  for (const name of CODE_REVIEWS) if (name !== 'formal-verification') review(name);
  const result = push();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('形式検証の記録がない');
  expect(result.stderr).toContain('.claude/skills/formal-verification/SKILL.md');
  review('formal-verification');
  expect(push().status).toBe(0);
});

it.each([
  '検証 packages/core/src/a.oracle.test.ts（同点の順位を 50 件まで）',
  '検証 `packages/core/src/a.oracle.test.ts`（同点の順位を 50 件まで）',
  '検証 packages/core/src/verification/v.test.ts（区切りの順番）',
  '対象外（文言だけの変更）',
])('形式検証の結果「%s」を記録する', (result) => {
  commit(LOGIC, 'export const a = 2;\n');
  commit('packages/core/src/a.oracle.test.ts', ORACLE);
  commit('packages/core/src/verification/v.test.ts', 'it();\n');
  expect(record('formal-verification', `- ${LOGIC}: ${result}\n`).status).toBe(0);
});

it.each([
  '問題なし',
  '対象外',
  '対象外（ ）',
  '検証 packages/core/src/a.oracle.test.ts',
  '検証 packages/core/src/none.oracle.test.ts（同点の順位）',
  '検証 packages/core/src/a.test.ts（同点の順位）',
  '検証 packages/core/src/other.oracle.test.ts（ほかのファイルの検査）',
  '検証 apps/web/a.oracle.test.ts（ほかのパッケージの検査）',
  '検証 packages/core/src/commented.oracle.test.ts（owns がコメントの中だけ）',
])('形式検証の結果「%s」は記録せず、書き方を伝える', (result) => {
  commit(LOGIC, 'export const a = 2;\n');
  commit('packages/core/src/a.oracle.test.ts', ORACLE);
  commit('packages/core/src/a.test.ts', 'it();\n');
  commit(
    'packages/core/src/other.oracle.test.ts',
    "oracleProperty({ owns: ['src/ab.ts#f'], law: { authority: 'src/a.ts' } });\n",
  );
  commit('apps/web/a.oracle.test.ts', ORACLE);
  commit('packages/core/src/commented.oracle.test.ts', `// ${ORACLE}oracleProperty({});\n`);
  const refused = record('formal-verification', `- ${LOGIC}: ${result}\n`);
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain('「対象外（理由）」');
  expect(refused.stderr).toContain(`- ${LOGIC}`);
});

const SCREEN = 'apps/web/app/a.tsx';

it('画面の見た目を変えうるコードを変えたら、ほかの見直しとは別にデザインの記録も求める', () => {
  commit(SCREEN, 'export const a = 2;\n');
  recordCodeReviews();
  const result = push();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('デザインを見直した記録がない');
  expect(result.stderr).toContain('.claude/skills/design/SKILL.md');
  review('design');
  expect(push().status).toBe(0);
});

it.each([
  'apps/web/app/a.test.tsx',
  'apps/web/app/testing/a.bench.tsx',
  'apps/web/lib/a.ts',
  'apps/api/src/a.ts',
])('%s だけを変えたら、デザインの記録は求めない', (path) => {
  commit(path, 'export const a = 2;\n');
  recordCodeReviews();
  expect(push().status).toBe(0);
});

it.each([
  'apps/web/app/globals.css',
  'apps/web/app/styles.ts',
  'apps/web/components/ui/button.tsx',
  'apps/web/components/ui/surface.ts',
])('%s を変えたら、デザインの記録を求める', (path) => {
  commit(path, 'a {}\n');
  recordCodeReviews();
  expect(push().stderr).toContain('デザインを見直した記録がない');
});

it.each([
  '画面 /settings（保存は 1 つ。説明なし）写真 なし（「使い方」に写っていない）',
  '画面 /settings（保存は 1 つ。説明なし）写真 ja/a.png、en/a.png',
  '対象外（読み上げの名前だけの変更）',
])('デザインの結果「%s」を記録する', (result) => {
  commit('packages/manual/images/ja/a.png', '1');
  commit('packages/manual/images/en/a.png', '1');
  commit(SCREEN, 'export const a = 2;\n');
  expect(record('design', `- ${SCREEN}: ${result}\n`).status).toBe(0);
});

it.each([
  '問題なし',
  '画面 /settings',
  '画面（見た）写真 なし（写っていない）',
  '画面 /settings（ ）写真 なし（写っていない）',
  '対象外',
  // 「使い方」の写真を撮り直したかを書いていない、理由がない、撮り直していない
  '画面 /settings（保存は 1 つ）',
  '画面 /settings（保存は 1 つ）写真 なし',
  '画面 /settings（保存は 1 つ）写真 ja/a.png、ja/b.png',
])('デザインの結果「%s」は記録せず、書き方を伝える', (result) => {
  commit('packages/manual/images/ja/a.png', '1');
  commit(SCREEN, 'export const a = 2;\n');
  const refused = record('design', `- ${SCREEN}: ${result}\n`);
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain('「画面 <開いたパス>（見たことと結果）写真 ');
});

it('「使い方」の写真を消しただけでは、撮り直したと記録できない', () => {
  commit('packages/manual/images/ja/a.png', '1');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('rm', '-q', 'packages/manual/images/ja/a.png');
  commit(SCREEN, 'export const a = 2;\n');
  const report = `- ${SCREEN}: 画面 /settings（保存は 1 つ）写真 ja/a.png\n`;
  expect(record('design', report).status).toBe(1);
});

it('検査だけを直しても、形式検証の記録は有効のまま', () => {
  commit(LOGIC, 'export const a = 2;\n');
  review('formal-verification');
  commit('packages/core/src/a.oracle.test.ts', ORACLE);
  expect(push().stderr).not.toContain('形式検証の記録がない');
  commit(LOGIC, 'export const a = 3;\n');
  expect(push().stderr).toContain('形式検証の記録がない');
});

it('名前に [ ] のあるファイルの検査も、owns から見つける', () => {
  const file = 'apps/web/app/notes/[id]/a.ts';
  const oracle = 'apps/web/app/notes/[id]/a.oracle.test.ts';
  commit(file, 'export const a = 2;\n');
  commit(oracle, "oracleProperty({ owns: ['lib/b.ts#g', 'app/notes/[id]/a.ts#f'] });\n");
  expect(record('formal-verification', `- ${file}: 検証 ${oracle}（場面）\n`).status).toBe(0);
});

it('記録したあとに検査を消すと、形式検証の記録は無効になる', () => {
  commit(LOGIC, 'export const a = 2;\n');
  commit('packages/core/src/a.oracle.test.ts', ORACLE);
  const verified = '検証 packages/core/src/a.oracle.test.ts（同点の順位）';
  expect(record('formal-verification', `- ${LOGIC}: ${verified}\n`).status).toBe(0);
  expect(push().stderr).not.toContain('形式検証の記録がない');
  git('rm', '-q', 'packages/core/src/a.oracle.test.ts');
  git('commit', '-qm', '検査を消す');
  expect(push().stderr).toContain('形式検証の記録がない');
});

it.each([
  'apps/web/lib/a.test.tsx',
  'apps/web/lib/testing/world.ts',
  'apps/web/vitest.config.ts',
  'apps/e2e/tests/a.ts',
  'packages/core/src/verification/model.ts',
  'packages/adapters/src/notes/contract.ts',
  'packages/adapters/src/search/semantic-contract.ts',
  'scripts/a.mjs',
])('製品のコードでない %s では、形式検証を求めない', (path) => {
  commit(path, 'export const a = 1;\n');
  expect(push().stderr).not.toContain('形式検証の記録がない');
});

it('英語を直し忘れた文章の push を止め、所を示す。直さなくてよい理由があれば通す', () => {
  git('switch', 'main');
  commit('README.en.md', '# About\n');
  commit('README.md', '# 説明\n');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-C', 'work');
  commit('README.md', '# 使い方\n');
  expect(push().stderr).toContain('片方だけを変えた文章がある');
  expect(run(['translation']).stdout).toBe('README.md: 使い方\nREADME.md: 説明\n');
  expect(record('translation', '- README.md: 問題なし\n').status).toBe(1);
  const reason = '- README.md: 対象外（言い換えただけで、英語の意味は変わらない）\n';
  expect(record('translation', reason).status).toBe(0);
  expect(push().status).toBe(0);
});
