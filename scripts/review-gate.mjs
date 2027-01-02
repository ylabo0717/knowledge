/**
 * Claude Code と Codex からの push で見直しの記録を確かめる。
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
 *   node scripts/review-gate.mjs translation                         日本語と英語の片方だけを変えた所を出す
 *   node scripts/review-gate.mjs check                               pre-push が呼ぶ。標準入力は git が pre-push に渡す行
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { declarationsOf } from '@tanstack/oracles/declarations';
import { oneSidedChanges } from './translations.mjs';

const outputs = new Map();

/** git の出力。見直しの種類ごとに同じ差分を取るので、同じ引数なら前の出力を使う（ここからはリポジトリを変えない） */
const git = (...args) => {
  const key = args.join('\0');
  if (!outputs.has(key))
    outputs.set(
      key,
      execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 }),
    );
  return outputs.get(key);
};

/** 比べる元にする main のコミット。main を取り込んでいれば、取り込んだ所 */
const baseOf = (commit) => git('merge-base', 'origin/main', commit).trim();

const hash = (lines) => createHash('sha256').update(lines.join('\n')).digest('hex');

/** main から変えたファイルと、その差分。ファイルが多くても git を呼ぶ回数が増えないよう、まとめて取ってから分ける */
const changedFiles = (commit, options, paths) => {
  const base = baseOf(commit);
  const diff = (...more) =>
    git(
      ...['diff', '--no-renames', '--no-ext-diff', '--no-color', ...more, base, commit],
      ...['--', ...paths],
    );
  // 差分の見出しのファイル名は日本語などが記号に変わるので、名前は別に取る。並びは差分と同じ
  const files = diff('--name-only', '-z').split('\0').slice(0, -1);
  // 中身の CR などを行の頭と見なさないよう、m フラグは使わない。
  // ふつうのファイルをリンクに変えると、同じ見出しの差分が 2 つ続くので、見出しごとにまとめる
  const sections = Map.groupBy(
    diff(...options)
      .split(/(?<=^|\n)(?=diff --git )/)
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

/**
 * 画面の文言と、メールの文面を書く中核と、画面に出ることのある文を返す API（エラーの文、投稿された HTML に足す知らせ）と、「使い方」の本文。
 * 画面のコードに直に書いた日本語は pnpm lint が落とすので見ない。AI エージェントへの案内（mcp.ts）と API の仕様書（openapi.ts）は、画面に出ない
 */
const WORDING_PATHS = [
  ':(top)apps/web/messages/ja.json',
  ':(top)packages/core/src',
  ':(top)apps/api/src',
  // 利用者の PC で動くので messages を読めず、日英の文を自分で持つ
  ':(top)apps/web/public/claude-desktop',
  ':(top)apps/web/public/ai-review',
  ':(top)packages/manual/pages/ja',
  ':(top,exclude)apps/api/src/mcp.ts',
  ':(top,exclude)apps/api/src/openapi.ts',
  ':(top,exclude)packages/core/src/verification',
  ':(top,exclude,glob)**/*.test.ts',
  ':(top,exclude,glob)**/*.bench.ts',
];

/** 日本語の文字がある行か。約物や矢印だけの文も拾うため、ASCII と英文の引用符・ダッシュのほかの文字で見分ける（「…」は日本語でも使うので、英文でも拾う） */
const hasJapanese = (text) => /[^ -~\t‘’“”–—]/.test(text);

/** コードの中の、画面に出る文がある行か。コメントと、画面に出ない例外とログの文は除く */
const hasWording = (line) =>
  !/^\s*(\/\/|\/?\*)|\bError\(|\blogger\./.test(line) &&
  hasJapanese(line.replace(/\s\/\/\s.*$/, ''));

/** 1 つのファイルの、足した・変えた文章の行。ほかのコードを変えても、消しただけでも変わらない */
const changedWording = ({ file, diff }) =>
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
    // 「使い方」の本文では、太字（**）や箇条書き（*）で始まる行もコメントではない
    .filter(file.endsWith('.md') ? hasJapanese : hasWording);

/** 形式検証の対象になりうる製品のコード。テストと、テストだけが使うもの、設定のファイルは除く */
const PRODUCT_PATHS = [
  ':(top,glob)apps/**/*.ts',
  ':(top,glob)apps/**/*.tsx',
  ':(top,glob)packages/**/*.ts',
  ':(top)apps/web/public/claude-desktop',
  ':(top)apps/web/public/ai-review',
  ':(top,exclude)apps/e2e',
  ':(top,exclude)packages/core/src/verification',
  ':(top,exclude,glob)**/*.test.ts',
  ':(top,exclude,glob)**/*.test.tsx',
  ':(top,exclude,glob)**/*.bench.ts',
  ':(top,exclude,glob)**/testing/**',
  // 同じ接続口の実装がどれも通る共通テスト
  ':(top,exclude,glob)packages/adapters/src/**/contract.ts',
  ':(top,exclude,glob)packages/adapters/src/**/*-contract.ts',
  ':(top,exclude,glob)**/*.config.ts',
  ':(top,exclude,glob)**/vitest.setup.ts',
];

/** 「使い方」に書くことが増えうるもの。製品のコードに、画面の文言と、AI エージェントに配るプラグインを足す */
const MANUAL_PATHS = [
  ...PRODUCT_PATHS,
  ':(top)apps/web/messages/ja.json',
  ':(top)plugins/knowledge',
];

/** 実装の前に調べることになりうるもの。「使い方」と同じものに、見た目だけを変える css を足す */
const RESEARCH_PATHS = [...MANUAL_PATHS, ':(top,glob)apps/web/**/*.css'];

/** 「使い方」の本文か写真を、足すか直すかしたか。英語は translation が、中身が変更に合っているかは自動レビューが見る */
const hasManualChange = (commit) =>
  changedFiles(
    commit,
    ['--diff-filter=d'],
    [':(top)packages/manual/pages/ja', ':(top)packages/manual/images'],
  ).length > 0;

/** 見た目が変わりうるコード。styles.ts と surface.ts は、多くの画面で使うクラスの置き場。文言だけの変更は yomiyasu で見る */
const DESIGN_PATHS = [
  ':(top,glob)apps/web/app/**/*.tsx',
  ':(top,glob)apps/web/components/**/*.tsx',
  ':(top,glob)apps/web/**/*.css',
  ':(top)apps/web/app/styles.ts',
  ':(top)apps/web/components/ui/surface.ts',
  ':(top,exclude,glob)**/*.test.tsx',
  ':(top,exclude,glob)**/testing/**',
];

/** 見直しの対象にしない理由を書いた結果か */
const isExempt = (result) => /^対象外（.*[^\s）].*）$/.test(result);

/**
 * 調査の結果として読めるか。「調べた」とだけ書いて済ませられないよう、見たものの数と、そこから決めたことを書かせる。
 * 数の下限は、調べる変更のうちいちばん軽いもの（.claude/skills/research/SKILL.md の表）に合わせる
 */
const isResearch = (result) => {
  if (isExempt(result)) return true;
  const counts = /^調査（サービス (\d+)、OSS (\d+)、UX の調査 (\d+)。.*[^\s）].*）$/.exec(result);
  if (!counts) return false;
  const [services, oss, studies] = counts.slice(1).map(Number);
  return services + oss >= 2 && studies >= 1;
};

/** 「使い方」の写真の置き場 */
const PHOTOS = 'packages/manual/images/';

/**
 * デザインの結果として読めるか。どの画面で見たかか、見た目が変わらない理由を書かせ、画面を開かずに「問題なし」と記録できないようにする。
 * 「使い方」に写っている画面を変えて写真を撮り忘れることが続いたので、撮り直した写真か、撮り直さない理由も書かせる。
 * 撮り直したと書くだけで済まないよう、その写真がコミットにあり、main から変わっていることも確かめる
 */
const isDesignReview = (result, _file, commit) => {
  if (isExempt(result)) return true;
  const photos = /^画面 \/\S*（.*[^\s）].*）写真 (.+)$/.exec(result)?.[1];
  if (photos === undefined) return false;
  if (/^なし（.*[^\s）].*）$/.test(photos)) return true;
  const retaken = changedFiles(commit, [], [`:(top)${PHOTOS}`]).map(({ file }) => file);
  return photos
    .split('、')
    .map((photo) => PHOTOS + photo)
    .every((path) => retaken.includes(path) && contentIn(commit, path) !== undefined);
};

/** コミットにあるファイルの中身。なければ undefined */
const contentIn = (commit, path) => {
  const exists = git('ls-tree', '--name-only', '--full-tree', commit, '--', path) !== '';
  return exists ? git('show', `${commit}:${path}`) : undefined;
};

/** 日本語と英語でそろえる文書。スキルなど、対になる言語のないものは translations.mjs が除く */
const TRANSLATED_PATHS = [':(top)apps/web/messages', ':(top,glob)**/*.md', ':(top,exclude).claude'];

/** そのコミットで、日本語と英語の片方だけを変えた所 */
const untranslated = (file, commit) => {
  const base = baseOf(commit);
  return oneSidedChanges(
    file,
    (path) => contentIn(base, path),
    (path) => contentIn(commit, path),
  );
};

/** 検査の owns（確かめる関数。パッケージからの道で「lib/x.ts#関数名」か「lib/x.ts」）に、そのファイルがあるか */
const owns = (oracle, content, file) => {
  const root = oracle.split('/').slice(0, 2).join('/');
  return declarationsOf(oracle, content).entries.some(
    (owned) => `${root}/${owned.split('#')[0]}` === file,
  );
};

/**
 * 形式検証の結果として読めるか。検証したなら検査のファイルを、しなかったなら理由を書かせる。
 * 「問題なし」とだけ書いて、検証も判断もせずに記録できないようにする。変えたファイルを確かめない検査も受け付けない。
 * 順番のモデルの検査（verification）は、製品のコードを動かさずに写したものなので、対応は人が確かめる
 */
const isVerification = (result, file, commit) => {
  if (isExempt(result)) return true;
  const path = /^検証 `?([^\s`（]+)`?（.*[^\s）].*）$/.exec(result)?.[1];
  const content = path && contentIn(commit, path);
  if (!content) return false;
  if (/^packages\/core\/src\/verification\/.*\.test\.ts$/.test(path)) return true;
  return /\.oracle\.test\.tsx?$/.test(path) && owns(path, content, file);
};

const recordCommand = (name) => `node scripts/review-gate.mjs record ${name} <結果のファイル>`;

/** 変えたコード全体を見る見直しに共通の、差分の取り方と指紋 */
const CODE = { options: ['--binary'], paths: CODE_PATHS, fingerprint: codeFingerprint };

/**
 * 見直しの種類。options と paths は差分の取り方、fingerprint は 1 つのファイルの見直すものの指紋で、見直すものがなければ undefined。
 * once は、ファイルごとではなく、変更全体に 1 つの結果を書くもの。reusable は、コードを直しても結果が変わらないので、前に記録した文も、ほかの見直しと同じ文も使えるもの。unneeded は、そのコミットなら記録が要らないか。
 * accepts は、結果の書き方が決まっているときに、そのコミットでも成り立つかを確かめる（なければ、何か書いてあればよい）。form はその書き方
 */
const REVIEWS = {
  // 思いつきで作らず、ほかの製品や UX の調査から学んで形を決めるようにする。
  // 実装の前に調べたかはここからは分からないので、何を見て何を決めたかを書かせ、プルリクエストで読めるようにする
  research: {
    ...CODE,
    paths: RESEARCH_PATHS,
    once: true,
    reusable: true,
    accepts: isResearch,
    form: '「調査（サービス <数>、OSS <数>、UX の調査 <数>。取り入れたことと、取り入れなかったこと）」（サービスと OSS は合わせて 2 つ以上、UX の調査は 1 件以上）か「対象外（調べなくてよい理由）」',
    steps: [
      '調査の記録がないので、push を止めました。',
      '1. 機能を足すか改善したか、画面や操作を変えたなら、.claude/skills/research/SKILL.md に従って調べ、分かったことに合わせて実装を直す',
      '2. 同じスキルの表で「調べない」とした変更（不具合の修正など）なら、その理由を書く',
      `3. 「- 全体: 結果」をファイルに書き、${recordCommand('research')} で記録する。公開されるので、参考にしたサービスや OSS の名前は書かない`,
    ],
  },
  // 足した機能が知られないまま使われないことと、説明が古いまま残ることを防ぐ。書けば文章の見直しが要るので、その前に求める
  manual: {
    ...CODE,
    paths: MANUAL_PATHS,
    once: true,
    unneeded: hasManualChange,
    accepts: isExempt,
    form: '「対象外（「使い方」に書くことも直すこともない理由）」',
    steps: [
      '製品を変えたのに「使い方」を書いていないので、push を止めました。',
      '1. 使う人から見て、できることが増えたか、操作や結果が変わったなら、packages/manual/pages の日英のページを足すか直す。書き方は .claude/skills/verify-knowledge/features/help.md の「ページを書く」',
      `2. 使う人から見て何も変わらないなら、「- 全体: 対象外（理由）」をファイルに書き、${recordCommand('manual')} で記録する`,
    ],
  },
  yomiyasu: {
    options: ['--unified=0'],
    paths: WORDING_PATHS,
    fingerprint: ({ file, diff }) => {
      const lines = changedWording({ file, diff });
      return lines.length > 0 ? hash([file, ...lines]) : undefined;
    },
    steps: [
      '画面・メール・「使い方」の文章を見直した記録がないので、push を止めました。',
      '1. node scripts/review-gate.mjs wording が出す文章を、/yomiyasu（Skill ツールの yomiyasu:yomiyasu）で精査する',
      '2. .claude/skills/wording/SKILL.md の決まりと用語を優先して直し、日英をそろえてコミットする',
      `3. 結果をファイルに書き、${recordCommand('yomiyasu')} で記録してから push し直す`,
    ],
  },
  translation: {
    options: [],
    paths: TRANSLATED_PATHS,
    fingerprint: ({ file, diff }, commit) =>
      untranslated(file, commit).length > 0 ? codeFingerprint({ diff }) : undefined,
    accepts: isExempt,
    form: '「対象外（もう片方の言語を変えなくてよい理由）」',
    steps: [
      '日本語と英語の片方だけを変えた文章があるので、push を止めました。',
      '1. node scripts/review-gate.mjs translation が出す所の、もう片方の言語も直してコミットする。両方を変えた所は、記録が要らない',
      `2. 意味が変わらず直さなくてよい所（誤字の直しなど）は、理由をファイルに書き、${recordCommand('translation')} で記録する`,
    ],
  },
  design: {
    ...CODE,
    paths: DESIGN_PATHS,
    accepts: isDesignReview,
    form: '「画面 <開いたパス>（見たことと結果）写真 <撮り直した「使い方」の写真。例 ja/edit.png、en/edit.png>」か「画面 <開いたパス>（見たことと結果）写真 なし（撮り直さなくてよい理由）」か「対象外（見た目が変わらない理由）」',
    steps: [
      '画面のデザインを見直した記録がないので、push を止めました。',
      '1. 変えた画面を開き、.claude/skills/design/SKILL.md の「目で見て確かめること」に 1 つずつ答える',
      '2. 当てはまるものを直してコミットし、直した画面をもう一度見る。「使い方」（packages/manual/images）に写っている画面なら、写真を撮り直す',
      `3. ファイルごとの結果をファイルに書き、${recordCommand('design')} で記録する`,
    ],
  },
  simplify: {
    ...CODE,
    steps: [
      'コードを整理した記録がないので、push を止めました。',
      '1. 実装とテストを終えてコミットし、/simplify origin/main...HEAD（Skill ツールの simplify）で、main から変えたコードを整理する',
      '2. 振る舞いを変えていないことをテストで確かめ、整理だけのコミットにする',
      `3. 結果をファイルに書き、${recordCommand('simplify')} で記録する`,
    ],
  },
  'formal-verification': {
    ...CODE,
    paths: PRODUCT_PATHS,
    accepts: isVerification,
    form: '「検証 <そのファイルを owns に書いた *.oracle.test.ts>（調べた約束と範囲）」か「対象外（理由）」',
    steps: [
      '形式検証の記録がないので、push を止めました。',
      '1. .claude/skills/formal-verification/SKILL.md を読み、変えたファイルごとに、検証の対象かを決める',
      '2. 対象なら、約束を TanStack Oracles の検査（*.oracle.test.ts）に書いて通し、oracle-gaps で見逃しを調べてコミットする',
      `3. ファイルごとの結果をファイルに書き、${recordCommand('formal-verification')} で記録する`,
    ],
  },
  'code-review': {
    ...CODE,
    steps: [
      'コードレビューの記録がないので、push を止めました。',
      '1. 実装とテストを終えてコミットし、/code-review medium origin/main...HEAD（Skill ツールの code-review）を実行する',
      '2. REVIEW.md「差分の外も読んで確かめるもの」を、差分に 1 つずつ当てはめて確かめる（/code-review が REVIEW.md を読まないことがあるため）',
      '3. 見つかった問題を直してコミットし、直した所をもう一度確かめる',
      `4. 結果をファイルに書き、${recordCommand('code-review')} で記録する`,
    ],
  },
  'security-review': {
    ...CODE,
    steps: [
      'セキュリティレビューの記録がないので、push を止めました。',
      '1. 実装とテストを終えてコミットし、git remote set-head origin main のあと /security-review（Skill ツールの security-review）を実行する',
      '2. 見つかった問題を直してコミットし、問題がなくなるまで 1 を繰り返す',
      `3. 結果をファイルに書き、${recordCommand('security-review')} で記録してから push し直す`,
    ],
  },
};

/** ファイルごとではなく、変更の組み合わせ全体の記録の名前 */
const WHOLE = '全体';

/** その見直しの結果として認めるか。書き方の決まりは、ファイルごとの結果と、once の全体の結果に掛ける */
const isAccepted = (name, { file, result }, commit) =>
  (file === WHOLE && !REVIEWS[name].once) ||
  (REVIEWS[name].accepts?.(result, file, commit) ?? true);

/** 記録は手元の .git の中に置き、コミットしない。1 行に 1 つのファイルの記録（指紋と、結果の行）を書く */
const recordPath = (name) => git('rev-parse', '--git-path', `${name}-reviewed.jsonl`).trim();

const readRecords = (name) => {
  const path = recordPath(name);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return []; // 書きかけで壊れた行は、記録がないものとして扱う
      }
    });
};

/** 見直すもののあるファイルと、その指紋。変更を取り消したファイルがあると残りの組み合わせが変わるので、全体の指紋も持つ */
const filesToReview = (name, commit) => {
  const { options, paths, fingerprint, once, unneeded } = REVIEWS[name];
  const files = (unneeded?.(commit) ? [] : changedFiles(commit, options, paths))
    .map((changed) => ({ file: changed.file, print: fingerprint(changed, commit) }))
    .filter(({ print }) => print);
  const whole = { file: WHOLE, print: hash(files.map(({ print }) => print)) };
  return { files: once && files.length > 0 ? [whole] : files, commit, whole };
};

/** いまの変更についての記録。検証に使った検査を記録のあとで消すなどして、認められなくなったものは除く */
const currentRecords = (name, { files, commit, whole }) => {
  const prints = new Set([...files, whole].map(({ print }) => print));
  return readRecords(name).filter((it) => prints.has(it.print) && isAccepted(name, it, commit));
};

/** 見直しの記録がないもの。直したあとは変わったファイルだけ、変更を取り消しただけなら全体になる */
const unreviewed = (name, target) => {
  const { files, whole } = target;
  if (files.length === 0) return [];
  const recorded = new Set(currentRecords(name, target).map(({ print }) => print));
  const changed = files.filter(({ print }) => !recorded.has(print));
  if (changed.length > 0) return changed;
  return recorded.has(whole.print) ? [] : [whole];
};

/** 結果のファイルの行のうち、「- 」で始まるもの */
const readReport = (path) => {
  if (!path || !existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .flatMap((line) => /^\s*-\s+(.*)$/.exec(line)?.[1] ?? []);
};

/** 「対象: 見たことと結果」の行の結果。名前にコロンがあっても取り違えないよう、対象の名前から探す */
const resultsFor = (target, report) =>
  report.flatMap((line) => {
    const name = [`\`${target}\``, target].find((it) => line.startsWith(it));
    const result = name && /^\s*[:：]\s*(\S.*)$/.exec(line.slice(name.length))?.[1].trim();
    return result ? [{ target, result }] : [];
  });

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
    `使い方: node scripts/review-gate.mjs <record <${Object.keys(REVIEWS).join('|')}> <結果のファイル>|results|wording|translation|check>`,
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
  const target = filesToReview(name, 'HEAD');
  const files = unreviewed(name, target);
  if (files.length === 0) {
    console.log(`/${name} の記録が要るファイルはありません。`);
    return 0;
  }
  // 同じ結果のファイルですべての見直しをまとめて記録したり、直す前の結果で記録し直したりできないようにする。
  // reusable の見直しは、コードを直しても文が変わらないので、この照合に混ぜない（調べない理由と「使い方」に書かない理由が同じになることも多い）
  const { form = '見たことと結果', reusable } = REVIEWS[name];
  const usedOnce = Object.keys(REVIEWS).filter((it) => !reusable && !REVIEWS[it].reusable);
  const used = new Set(usedOnce.flatMap(readRecords).map(resultLine));
  const report = readReport(reportPath);
  const records = files.map((it) => {
    // 全体の結果は、フォルダーの行では済ませない
    const targets = it === target.whole ? [it.file] : [it.file, `${dirname(it.file)}/`];
    const result = targets
      .flatMap((name) => resultsFor(name, report))
      .find(
        (written) =>
          !used.has(resultLine(written)) &&
          isAccepted(name, { ...it, result: written.result }, target.commit),
      );
    return { ...it, ...result };
  });
  const missing = records.filter(({ result }) => !result);
  if (missing.length > 0) {
    console.error(
      [
        `/${name} の結果が書かれていないファイルがあるので、記録しませんでした。`,
        `見直しをまだ実行していなければ、先に実行してください。終えていれば、次のファイルの結果を「- ファイル: 結果」の形で 1 行ずつファイルに書き、${recordCommand(name)} で記録してください。`,
        `結果には、${form}を書きます。同じフォルダーのファイルは「- フォルダー/: 結果」の 1 行にまとめられます。${reusable ? '' : '前の記録に使った行は数えません。'}`,
        ...missing.map(({ file }) => `- ${file}`),
      ].join('\n'),
    );
    return 1;
  }
  // 前の行が書きかけで終わっていても続けて読めるよう、改行から始める
  const lines = [...records, target.whole].map((it) => `\n${JSON.stringify(it)}`);
  appendFileSync(recordPath(name), lines.join(''));
  console.log(`いまの変更を、/${name} で見直し済みとして記録しました。`);
  return 0;
};

/** いまの変更についての結果だけを、見直しごとにまとめて出す。直す前のファイルの結果は出さない */
const results = () => {
  let status = 0;
  for (const name of Object.keys(REVIEWS)) {
    const target = filesToReview(name, 'HEAD');
    const lines = currentRecords(name, target)
      .filter(({ result }) => result)
      .map(resultLine);
    if (lines.length > 0) console.log([`### /${name}`, '', ...new Set(lines), ''].join('\n'));
    const missing = unreviewed(name, target).map(({ file }) => file);
    if (missing.length > 0) {
      console.error(`/${name} の記録がありません: ${missing.join(', ')}`);
      status = 1;
    }
  }
  return status;
};

const wording = () => {
  const { options, paths } = REVIEWS.yomiyasu;
  for (const line of changedFiles('HEAD', options, paths).flatMap(changedWording))
    console.log(line);
  return 0;
};

const translation = () => {
  const { options, paths } = REVIEWS.translation;
  for (const { file } of changedFiles('HEAD', options, paths))
    for (const place of untranslated(file, 'HEAD')) console.log(`${file}: ${place}`);
  return 0;
};

const check = () => {
  // 人が手で push するときは対象にしない
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: Turborepo のタスクではなく Git フックから呼ぶ
  const codex = process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID;
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: Turborepo のタスクではなく Git フックから呼ぶ
  if (!codex && !process.env.CLAUDECODE) return 0;
  const branches = readFileSync(0, 'utf8')
    .split('\n')
    .map((line) => line.split(' ').slice(-3)) // 先頭の欄（送り元の式）は空白を含むことがあるので、後ろから取る
    .filter(([commit, ref]) => ref?.startsWith('refs/heads/') && !/^0+$/.test(commit))
    .map(([commit, ref]) => ({ commit, branch: ref.slice('refs/heads/'.length) }));
  // Claude Code は PR 作成前の見直しを必須とし、作成後の修正は PR の自動レビューに任せる。
  // Codex は修正のたびに手元の見直しの記録を残すため、PR 作成後も免除しない。
  const missing = Object.entries(REVIEWS).filter(([name]) =>
    branches.some(
      ({ commit, branch }) =>
        unreviewed(name, filesToReview(name, commit)).length > 0 && (codex || !hasOpenPull(branch)),
    ),
  );
  if (missing.length === 0) return 0;
  console.error(
    [
      ...(codex
        ? [
            `見直しの記録がないので、push を止めました（${missing.map(([name]) => name).join('、')}）。`,
            'AGENTS.md の「コミット後の見直し」に従って確認し、結果を記録してください。',
          ]
        : missing.flatMap(([, { steps }]) => steps)),
      'コードを直すと、それまでのコードの見直しの記録は無効になる。直した所を前の見直しの観点でも確かめて、記録し直すこと。',
      '見直しをせずに記録したり、--no-verify でフックを飛ばしたりしないこと。',
    ].join('\n'),
  );
  return 1;
};

const commands = { record, results, wording, translation, check };
const [name, ...args] = process.argv.slice(2);
process.exit(Object.hasOwn(commands, name ?? '') ? commands[name](...args) : usage());
