// 利用者が node install.mjs で動かす、連携プログラムの取り付けと取り外し（--uninstall）。
// 何度動かしても同じ結果になる。CLI をあとから入れたときや、Node.js を入れ替えたときも、もう一度動かせば直る
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENTS } from './agents.mjs';
import { homeOf, registration } from './browsers.mjs';
import { find } from './cli.mjs';

/** 置き場所に写すもの */
const PARTS = [
  'agents.mjs',
  'browsers.mjs',
  'cli.mjs',
  'extension',
  'host.mjs',
  'install.mjs',
  'review.mjs',
];

/** 覚えておく環境変数。CLI と、その設定の置き場所と、CLI が外へつなぐときのプロキシーと、信用する認証局。API キーのような秘密は、ファイルに写さない */
const VARIABLES = [
  'PATH',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'COPILOT_HOME',
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'],
  'NODE_EXTRA_CA_CERTS',
];

// import.meta.dirname のない古い Node.js でも、下の版の確認まで進めるようにする
const source = dirname(fileURLToPath(import.meta.url));
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const { origins, locale } = read(join(source, 'config.json'));
/** 利用者に出す文。言語は、ZIP を作った画面と同じにする */
const say = (ja, en) => (locale === 'ja' ? ja : en);

if (Number.parseInt(process.versions.node, 10) < 22) {
  console.error(
    say(
      `Node.js 22 以上が必要です（いまは ${process.versions.node}）。新しい Node.js をインストールしてから、もう一度実行してください。`,
      `Node.js 22 or later is required (you have ${process.versions.node}). Install a newer Node.js and run this again.`,
    ),
  );
  process.exit(1);
}

const home = homeOf(process.platform, process.env);
const manifest = join(home, 'extension', 'manifest.json');
/**
 * 拡張の ID を決める公開鍵。連携プログラムは、この ID の拡張からだけ起動できる。
 * この PC で初めて入れるときに作る。配るものに入れると、同じ鍵を書いただけの別の拡張も、同じ ID になれてしまう。
 * 秘密鍵は使わないので捨てる。入れ直しても ID が変わらないよう、前の鍵があれば引き継ぐ
 */
const key =
  (existsSync(manifest) && read(manifest).key) ||
  generateKeyPairSync('rsa', { modulusLength: 2048 })
    .publicKey.export({ type: 'spki', format: 'der' })
    .toString('base64');
const { files, commands, undo } = registration(process.platform, process.env, {
  node: process.execPath,
  key,
});

if (process.argv.includes('--uninstall')) {
  // 登録がもうなくても、残りを消す
  for (const [command, ...args] of undo) spawnSync(command, args, { stdio: 'ignore' });
  for (const path of [...files.map(({ path }) => path), home]) {
    rmSync(path, { recursive: true, force: true });
  }
  console.log(
    say(
      '連携プログラムを削除しました。拡張機能は、ブラウザーの拡張機能の一覧から削除してください。',
      "Removed the companion program. Remove the extension from your browser's extensions page.",
    ),
  );
  process.exit(0);
}

const installed = join(home, 'config.json');
const before = existsSync(installed) ? read(installed).origins : [];
// 置いたあとのフォルダーで動かしたときは、写すものがない
if (!existsSync(home) || realpathSync(home) !== source) {
  // フォルダーの全部は写さない。ZIP を、ほかのファイルのあるフォルダーに展開する人がいる
  for (const name of PARTS) cpSync(join(source, name), join(home, name), { recursive: true });
}
const config = {
  // 別の knowledge の ZIP で動かしたら、前の knowledge も使えるまま足す
  origins: [...new Set([...before, ...origins])],
  locale,
  env: Object.fromEntries(
    VARIABLES.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
  ),
};
const written = [
  // プロキシーの URL には、パスワードが入ることがある
  { path: installed, text: JSON.stringify(config, null, 2), mode: 0o600 },
  { path: manifest, text: JSON.stringify({ ...read(manifest), key }, null, 2) },
  { path: join(home, 'extension', 'config.json'), text: JSON.stringify({ locale }) },
  ...files,
];
for (const { path, text, mode } of written) {
  mkdirSync(dirname(path), { recursive: true });
  // 前のファイルを消してから書く。上書きでは mode が変わらない
  rmSync(path, { force: true });
  writeFileSync(path, text, { mode });
}
for (const [command, ...args] of commands) {
  const { status } = spawnSync(command, args, { stdio: 'ignore' });
  if (status !== 0) {
    console.error(
      say(
        '連携プログラムをブラウザーに登録できませんでした。レジストリの変更が制限されている可能性があります。',
        "Couldn't register the companion program with your browser. Changes to the registry may be restricted.",
      ),
    );
    process.exit(1);
  }
}

const names = Object.values(AGENTS)
  .filter(({ command }) => find(command))
  .map(({ name }) => name)
  .join(say('、', ', '));
// 「.」で始まるフォルダーは、macOS の選ぶ画面に出ない
const paste =
  process.platform === 'darwin'
    ? say(
        '\n   Command + Shift + G を押すと、パスを貼り付けて選べます。',
        '\n   Press Command + Shift + G to paste the path.',
      )
    : '';
console.log(
  say(
    `連携プログラムをインストールしました。
見つかった AI の CLI: ${names || 'なし。Claude Code・Codex CLI・GitHub Copilot CLI のどれかをインストールしてログインし、もう一度実行してください。'}

続けて、ブラウザーに拡張機能を追加します。
1. Chrome では chrome://extensions、Edge では edge://extensions を開き、「デベロッパー モード」（Edge では「開発者モード」）をオンにします。
2. 「パッケージ化されていない拡張機能を読み込む」（Edge では「展開して読み込み」）を押し、次のフォルダーを選びます。
   ${join(home, 'extension')}${paste}
3. knowledge を開いているタブで、ツールバーの「拡張機能」（パズルのピースのアイコン）から「knowledge AI review」を選び、「このサイトで使う」を押します。
すでに追加している場合は、拡張機能の一覧でこの拡張機能の更新のボタンを押します。

削除するには: node "${join(home, 'install.mjs')}" --uninstall`,
    `Installed the companion program.
AI CLIs found: ${names || 'none. Install Claude Code, Codex CLI, or GitHub Copilot CLI, sign in, and run this again.'}

Next, add the extension to your browser.
1. Open chrome://extensions in Chrome or edge://extensions in Edge, and turn on “Developer mode”.
2. Click “Load unpacked” and choose this folder:
   ${join(home, 'extension')}${paste}
3. In the tab where knowledge is open, click Extensions (the puzzle piece) in the toolbar, choose “knowledge AI review”, then click “Turn on for this site”.
If you've already added it, click its reload button on the extensions page instead.

To remove it: node "${join(home, 'install.mjs')}" --uninstall`,
  ),
);
