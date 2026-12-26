/**
 * Claude Code が書いたものを、プルリクエストを出す前に見直すための関門。
 * 見直しの種類と、どれをいつ通すかは下の REVIEWS に書く。
 * push の前の Git フック（lefthook.yml）から check を呼び、見直しの記録がなければ push を止める。
 * Claude Code の hooks（.claude/settings.json）はクラウドのプロジェクトのスレッドでは動かないので、Git フックで確かめる。
 *
 *   node scripts/review-gate.mjs record <見直しの名前>   見直しを終えて、問題がないことを確かめたあとに記録する
 *   node scripts/review-gate.mjs wording                             /yomiyasu で見直す文章（足した行と変えた行）を出す
 *   node scripts/review-gate.mjs check                               pre-push が呼ぶ。標準入力は git が pre-push に渡す行
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });

const hash = (lines) => createHash('sha256').update(lines.join('\n')).digest('hex');

/** main から変えた差分 */
const diffFromMain = (commit, options, paths) => {
  const base = git('merge-base', 'origin/main', commit).trim();
  return git(
    ...['diff', '--no-renames', '--no-ext-diff', '--no-color', ...options, base, commit],
    ...['--', ...paths],
  );
};

/**
 * main から変えたコードの指紋。文書だけなら undefined（CI と違い、手順の文書の deploy/README.md もレビューの対象にしない）。
 * 行番号とファイルのハッシュは除くので、main を取り込んでも、自分の変更の前後 3 行を main が変えていなければ変わらない
 */
const codeFingerprint = (commit) => {
  const diff = diffFromMain(
    commit,
    ['--binary'],
    [':/', ':(top,exclude,glob)**/*.md', ':(top,exclude)docs'],
  );
  if (diff === '') return undefined;
  const changes = diff
    .split('\n')
    .map((line) => (line.startsWith('@@ ') ? '@@' : line))
    .filter((line) => !line.startsWith('index '));
  return hash(changes);
};

/** 画面の文言と、メールの文面を書く中核。画面のコードに直に書いた日本語は pnpm lint が落とすので見ない */
const WORDING_PATHS = [
  ':(top)apps/web/messages/ja.json',
  ':(top)packages/core/src',
  ':(top,exclude)packages/core/src/verification',
  ':(top,exclude,glob)**/*.test.ts',
  ':(top,exclude,glob)**/*.bench.ts',
];

/** 日本語の文字列がある行か。約物や矢印だけの文も拾うため、ASCII と英文の引用符・ダッシュのほかの文字で見分ける（「…」は日本語でも使うので、英文でも拾う）。コメントと、画面に出ない例外の文は除く */
const hasWording = (line) =>
  !/^\s*(\/\/|\/?\*)|\bError\(/.test(line) &&
  /[^ -~\t‘’“”–—]/.test(line.replace(/\s\/\/\s.*$/, ''));

/** main から足した・変えた文章の行。ほかのコードを変えても、消しただけでも変わらない */
const changedWording = (commit) =>
  diffFromMain(commit, ['--unified=0'], WORDING_PATHS)
    .split(/^@@ .*$/m)
    .flatMap((hunk) => {
      const lines = hunk.split('\n').filter((line) => !/^(---|\+\+\+) /.test(line));
      // JSON で最後の項目を足す・消すと前の行のカンマが変わるので、同じかたまりの中でカンマを除いて比べる
      const text = (line) => line.slice(1).trim().replace(/,$/, '');
      const removed = lines.filter((line) => line.startsWith('-')).map(text);
      return lines
        .filter((line) => line.startsWith('+'))
        .map(text)
        .filter((line) => {
          const same = removed.indexOf(line);
          if (same >= 0) removed.splice(same, 1);
          return same < 0;
        });
    })
    .filter(hasWording);

/** 見直しの種類。fingerprint は見直すものの指紋で、見直すものがなければ undefined */
const REVIEWS = {
  yomiyasu: {
    fingerprint: (commit) => {
      const lines = changedWording(commit);
      return lines.length > 0 ? hash(lines) : undefined;
    },
    steps: [
      '画面かメールの文章を見直した記録がないので、push を止めました。',
      '1. node scripts/review-gate.mjs wording が出す文章を、/yomiyasu（Skill ツールの yomiyasu:yomiyasu）で精査する',
      '2. .claude/skills/wording/SKILL.md の決まりと用語を優先して直し、日英をそろえてコミットする',
      '3. node scripts/review-gate.mjs record yomiyasu で記録してから push し直す',
    ],
  },
  simplify: {
    fingerprint: codeFingerprint,
    steps: [
      'コードを整理した記録がないので、push を止めました。',
      '1. 実装とテストを終えてコミットし、/simplify origin/main...HEAD（Skill ツールの simplify）で、main から変えたコードを整理する',
      '2. 振る舞いを変えていないことをテストで確かめ、整理だけのコミットにする',
      '3. node scripts/review-gate.mjs record simplify で記録する',
    ],
  },
  'code-review': {
    fingerprint: codeFingerprint,
    steps: [
      'コードレビューの記録がないので、push を止めました。',
      '1. 実装とテストを終えてコミットし、/code-review medium origin/main...HEAD（Skill ツールの code-review）を実行する',
      '2. REVIEW.md「差分の外も読んで確かめるもの」を、差分に 1 つずつ当てはめて確かめる（/code-review が REVIEW.md を読まないことがあるため）',
      '3. 見つかった問題を直してコミットし、直した所をもう一度確かめる',
      '4. node scripts/review-gate.mjs record code-review で記録する',
    ],
  },
  'security-review': {
    fingerprint: codeFingerprint,
    steps: [
      'セキュリティレビューの記録がないので、push を止めました。',
      '1. 実装とテストを終えてコミットし、git remote set-head origin main のあと /security-review（Skill ツールの security-review）を実行する',
      '2. 見つかった問題を直してコミットし、問題がなくなるまで 1 を繰り返す',
      '3. node scripts/review-gate.mjs record security-review で記録してから push し直す',
    ],
  },
};

/** 記録は手元の .git の中に置き、コミットしない */
const recordPath = (name) => git('rev-parse', '--git-path', `${name}-passed`).trim();

const isRecorded = (name, print) =>
  existsSync(recordPath(name)) &&
  readFileSync(recordPath(name), 'utf8').split('\n').includes(print);

/** プルリクエストがもう出ているか。確かめられなければ、出ていないものとして扱う */
const hasOpenPull = (branch) => {
  const query = `state=open&per_page=1&head={owner}:${encodeURIComponent(branch)}`;
  try {
    const count = execFileSync(
      'gh',
      ['api', `repos/{owner}/{repo}/pulls?${query}`, '--jq', 'length'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    return Number(count) > 0;
  } catch {
    return false;
  }
};

const usage = () => {
  console.error(
    `使い方: node scripts/review-gate.mjs <record <${Object.keys(REVIEWS).join('|')}>|wording|check>`,
  );
  return 2;
};

const record = (name) => {
  if (!Object.hasOwn(REVIEWS, name ?? '')) return usage();
  if (git('status', '--porcelain').trim() !== '') {
    console.error(
      'コミットしていない変更があります。コミットしてレビューしてから記録してください。',
    );
    return 1;
  }
  const print = REVIEWS[name].fingerprint('HEAD');
  if (print) appendFileSync(recordPath(name), `${print}\n`);
  console.log(`いまの変更を、/${name} で見直し済みとして記録しました。`);
  return 0;
};

const wording = () => {
  for (const line of changedWording('HEAD')) console.log(line);
  return 0;
};

const check = () => {
  // 人が手で push するときは対象にしない
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: Turborepo のタスクではなく Git フックから呼ぶ
  if (!process.env.CLAUDECODE) return 0;
  const branches = readFileSync(0, 'utf8')
    .split('\n')
    .map((line) => line.split(' ').slice(-3)) // 先頭の欄（送り元の式）は空白を含むことがあるので、後ろから取る
    .filter(([commit, ref]) => ref?.startsWith('refs/heads/') && !/^0+$/.test(commit))
    .map(([commit, ref]) => ({ commit, branch: ref.slice('refs/heads/'.length) }));
  const missing = Object.entries(REVIEWS).filter(([name, { fingerprint }]) =>
    branches.some(({ commit, branch }) => {
      const print = fingerprint(commit);
      return print && !isRecorded(name, print) && !hasOpenPull(branch);
    }),
  );
  if (missing.length === 0) return 0;
  console.error(
    [
      ...missing.flatMap(([, { steps }]) => steps),
      'コードを直すと、それまでのコードの見直しの記録は無効になる。直した所を前の見直しの観点でも確かめて、記録し直すこと。',
      '見直しをせずに記録したり、--no-verify でフックを飛ばしたりしないこと。',
    ].join('\n'),
  );
  return 1;
};

const commands = { record, wording, check };
const [name, ...args] = process.argv.slice(2);
process.exit(Object.hasOwn(commands, name ?? '') ? commands[name](...args) : usage());
