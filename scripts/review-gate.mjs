/**
 * Claude Code が書いたものを、プルリクエストを出す前に見直すための関門。
 * 見直しの種類と、どれをいつ通すかは下の REVIEWS に書く。
 * push の前の Git フック（lefthook.yml）から check を呼び、見直しの記録がなければ push を止める。
 * 見直しをせずに記録だけが付くことがあったので、記録には、ファイルごとに何を見てどうだったかを求める。
 * 見直しを本当に実行したかは、ここからは確かめられない（クラウドのスレッドでは、会話の記録が手元に残らない）ので、
 * 結果はプルリクエストの説明に貼り、読んだ人が確かめられるようにする。
 * Claude Code の hooks（.claude/settings.json）はクラウドのプロジェクトのスレッドでは動かないので、Git フックで確かめる。
 *
 *   node scripts/review-gate.mjs record <見直しの名前> <結果のファイル>   見直しを終えて、問題がないことを確かめたあとに記録する
 *   node scripts/review-gate.mjs results                             プルリクエストの説明に貼る、記録した結果を出す
 *   node scripts/review-gate.mjs wording                             /yomiyasu で見直す文章（足した行と変えた行）を出す
 *   node scripts/review-gate.mjs check                               pre-push が呼ぶ。標準入力は git が pre-push に渡す行
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });

const hash = (lines) => createHash('sha256').update(lines.join('\n')).digest('hex');

/** main から変えたファイルと、その差分。ファイルが多くても git を呼ぶ回数が増えないよう、まとめて取ってから分ける */
const changedFiles = (commit, options, paths) => {
  const base = git('merge-base', 'origin/main', commit).trim();
  const diff = (...more) =>
    git(
      ...['diff', '--no-renames', '--no-ext-diff', '--no-color', ...more, base, commit],
      ...['--', ...paths],
    );
  // 差分の見出しのファイル名は日本語などが記号に変わるので、名前は別に取る。並びは差分と同じ
  const files = diff('--name-only', '-z').split('\0').slice(0, -1);
  // ふつうのファイルをリンクに変えると、同じ見出しの差分が 2 つ続くので、見出しごとにまとめる
  const sections = Map.groupBy(
    diff(...options)
      .split(/^(?=diff --git )/m)
      .filter((section) => section !== ''),
    (section) => section.slice(0, section.indexOf('\n')),
  );
  return [...sections.values()].map((parts, index) => ({
    file: files[index],
    diff: parts.join(''),
  }));
};

/** 文書だけの変更は対象にしない（手順の文書の deploy/README.md も） */
const CODE_PATHS = [':/', ':(top,exclude,glob)**/*.md', ':(top,exclude)docs'];

/**
 * 1 つのファイルの変えたコードの指紋。
 * 行番号とファイルのハッシュは除くので、main を取り込んでも、自分の変更の前後 3 行を main が変えていなければ変わらない
 */
const codeFingerprint = ({ diff }) =>
  hash(
    diff
      .split('\n')
      .map((line) => (line.startsWith('@@ ') ? '@@' : line))
      .filter((line) => !line.startsWith('index ')),
  );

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

/** 1 つのファイルの、足した・変えた文章の行。ほかのコードを変えても、消しただけでも変わらない */
const changedWording = ({ diff }) =>
  diff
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

const recordCommand = (name) => `node scripts/review-gate.mjs record ${name} <結果のファイル>`;

/** 見直しの種類。options と paths は差分の取り方、fingerprint は 1 つのファイルの見直すものの指紋で、見直すものがなければ undefined */
const REVIEWS = {
  yomiyasu: {
    options: ['--unified=0'],
    paths: WORDING_PATHS,
    fingerprint: ({ file, diff }) => {
      const lines = changedWording({ diff });
      return lines.length > 0 ? hash([file, ...lines]) : undefined;
    },
    steps: [
      '画面かメールの文章を見直した記録がないので、push を止めました。',
      '1. node scripts/review-gate.mjs wording が出す文章を、/yomiyasu（Skill ツールの yomiyasu:yomiyasu）で精査する',
      '2. .claude/skills/wording/SKILL.md の決まりと用語を優先して直し、日英をそろえてコミットする',
      `3. 結果をファイルに書き、${recordCommand('yomiyasu')} で記録してから push し直す`,
    ],
  },
  simplify: {
    options: ['--binary'],
    paths: CODE_PATHS,
    fingerprint: codeFingerprint,
    steps: [
      'コードを整理した記録がないので、push を止めました。',
      '1. 実装とテストを終えてコミットし、/simplify origin/main...HEAD（Skill ツールの simplify）で、main から変えたコードを整理する',
      '2. 振る舞いを変えていないことをテストで確かめ、整理だけのコミットにする',
      `3. 結果をファイルに書き、${recordCommand('simplify')} で記録する`,
    ],
  },
  'code-review': {
    options: ['--binary'],
    paths: CODE_PATHS,
    fingerprint: codeFingerprint,
    steps: [
      'コードレビューの記録がないので、push を止めました。',
      '1. 実装とテストを終えてコミットし、/code-review medium origin/main...HEAD（Skill ツールの code-review）を実行する',
      '2. REVIEW.md「差分の外も読んで確かめるもの」を、差分に 1 つずつ当てはめて確かめる（/code-review が REVIEW.md を読まないことがあるため）',
      '3. 見つかった問題を直してコミットし、直した所をもう一度確かめる',
      `4. 結果をファイルに書き、${recordCommand('code-review')} で記録する`,
    ],
  },
  'security-review': {
    options: ['--binary'],
    paths: CODE_PATHS,
    fingerprint: codeFingerprint,
    steps: [
      'セキュリティレビューの記録がないので、push を止めました。',
      '1. 実装とテストを終えてコミットし、git remote set-head origin main のあと /security-review（Skill ツールの security-review）を実行する',
      '2. 見つかった問題を直してコミットし、問題がなくなるまで 1 を繰り返す',
      `3. 結果をファイルに書き、${recordCommand('security-review')} で記録してから push し直す`,
    ],
  },
};

/** 記録は手元の .git の中に置き、コミットしない。1 行に 1 つのファイルの記録（指紋と、結果の行）を書く */
const recordPath = (name) => git('rev-parse', '--git-path', `${name}-reviewed.jsonl`).trim();

const readRecords = (name) => {
  const path = recordPath(name);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trimEnd().split('\n').map(JSON.parse);
};

/** 見直すもののあるファイルと、その指紋 */
const filesToReview = (name, commit) => {
  const { options, paths, fingerprint } = REVIEWS[name];
  return changedFiles(commit, options, paths)
    .map((changed) => ({ file: changed.file, print: fingerprint(changed) }))
    .filter(({ print }) => print);
};

/** 見直しの記録がないファイル。直したあとは、記録したときから変わったファイルだけになる */
const unreviewedFiles = (name, commit) => {
  const recorded = new Set(readRecords(name).map(({ print }) => print));
  return filesToReview(name, commit).filter(({ print }) => !recorded.has(print));
};

/** 結果のファイルの「- ファイル: 見たことと結果」の行 */
const readResults = (path) => {
  if (!path || !existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line) => {
      const [, target, result] = /^\s*-\s+`?(.+?)`?\s*[:：]\s*(\S.*)$/.exec(line) ?? [];
      return target ? [{ target, result: result.trim() }] : [];
    });
};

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
    `使い方: node scripts/review-gate.mjs <record <${Object.keys(REVIEWS).join('|')}> <結果のファイル>|results|wording|check>`,
  );
  return 2;
};

const resultLine = ({ target, result }) => `- ${target}: ${result}`;

const record = (name, reportPath) => {
  if (!Object.hasOwn(REVIEWS, name ?? '')) return usage();
  if (git('status', '--porcelain').trim() !== '') {
    console.error(
      'コミットしていない変更があります。コミットしてレビューしてから記録してください。',
    );
    return 1;
  }
  const files = unreviewedFiles(name, 'HEAD');
  if (files.length === 0) {
    console.log(`/${name} の記録が要るファイルはありません。`);
    return 0;
  }
  // 同じ結果のファイルで、すべての見直しをまとめて記録できないようにする
  const used = new Set(
    Object.keys(REVIEWS)
      .filter((other) => other !== name)
      .flatMap(readRecords)
      .map(resultLine),
  );
  const written = readResults(reportPath).filter((it) => !used.has(resultLine(it)));
  const records = files.map(({ file, print }) => ({
    file,
    print,
    ...written.find(({ target }) => target === file || target === `${dirname(file)}/`),
  }));
  const missing = records.filter(({ result }) => !result);
  if (missing.length > 0) {
    console.error(
      [
        `/${name} の結果が書かれていないファイルがあるので、記録しませんでした。`,
        `見直しをまだ実行していなければ、先に実行してください。終えていれば、次のファイルの結果を「- ファイル: 見たことと結果」の形で 1 行ずつファイルに書き、${recordCommand(name)} で記録してください。`,
        '同じフォルダーのファイルは「- フォルダー/: 見たことと結果」の 1 行にまとめられます。ほかの見直しの記録に使った行は数えません。',
        ...missing.map(({ file }) => `- ${file}`),
      ].join('\n'),
    );
    return 1;
  }
  const lines = records.map(({ print, target, result }) =>
    JSON.stringify({ print, target, result }),
  );
  appendFileSync(recordPath(name), `${lines.join('\n')}\n`);
  console.log(`いまの変更を、/${name} で見直し済みとして記録しました。`);
  return 0;
};

/** いまの変更についての結果だけを、見直しごとにまとめて出す。直す前のファイルの結果は出さない */
const results = () => {
  for (const name of Object.keys(REVIEWS)) {
    const prints = new Set(filesToReview(name, 'HEAD').map(({ print }) => print));
    const lines = readRecords(name)
      .filter(({ print }) => prints.has(print))
      .map(resultLine);
    if (lines.length > 0) console.log([`### /${name}`, '', ...new Set(lines), ''].join('\n'));
  }
  return 0;
};

const wording = () => {
  const { options, paths } = REVIEWS.yomiyasu;
  for (const line of changedFiles('HEAD', options, paths).flatMap(changedWording))
    console.log(line);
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
  const missing = Object.entries(REVIEWS).filter(([name]) =>
    branches.some(
      ({ commit, branch }) => unreviewedFiles(name, commit).length > 0 && !hasOpenPull(branch),
    ),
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

const commands = { record, results, wording, check };
const [name, ...args] = process.argv.slice(2);
process.exit(Object.hasOwn(commands, name ?? '') ? commands[name](...args) : usage());
