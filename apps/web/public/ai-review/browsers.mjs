// ブラウザーに連携プログラムを知らせる方法。OS ごとの違いを、書くファイルと動かすコマンドの一覧にして返す（ここでは何も変えない）
import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';

/** 拡張から呼ぶ名前。extension/host.js と合わせる */
const NAME = 'knowledge.ai_review';

/** Chrome と Edge（Linux では Chromium も）が、連携プログラムの登録を読む所 */
const PLACES = {
  darwin: ({ HOME }) =>
    ['Google/Chrome', 'Microsoft Edge'].map(
      (browser) => `${HOME}/Library/Application Support/${browser}/NativeMessagingHosts`,
    ),
  linux: ({ HOME, XDG_CONFIG_HOME }) =>
    ['google-chrome', 'chromium', 'microsoft-edge'].map(
      (browser) => `${XDG_CONFIG_HOME || `${HOME}/.config`}/${browser}/NativeMessagingHosts`,
    ),
  win32: () =>
    ['Google\\Chrome', 'Microsoft\\Edge'].map(
      (browser) => `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${NAME}`,
    ),
};

/** 連携プログラムの置き場所 */
export function homeOf(platform, env) {
  return platform === 'win32'
    ? win32.join(env.LOCALAPPDATA, 'knowledge-ai-review')
    : posix.join(env.HOME, '.knowledge-ai-review');
}

/** manifest.json の key から決まる拡張の ID（Chrome の決まり。公開鍵の SHA-256 の先頭 16 バイトを、a から p で書く） */
function extensionId(key) {
  const digest = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex');
  return digest
    .slice(0, 32)
    .replace(/./g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
}

/**
 * 登録に要るファイル（files）とコマンド（commands）、登録を消すときに消すファイル（gone）とコマンド（undo）。
 * node は、画面から起動したブラウザーの PATH にないことが多いので、いま動かしている Node.js の絶対パスで起動する
 */
export function registration(platform, env, { node, key }) {
  const home = homeOf(platform, env);
  const places = PLACES[platform](env);
  const manifest = (path) =>
    JSON.stringify(
      {
        name: NAME,
        description: 'knowledge AI review',
        path,
        type: 'stdio',
        // この拡張のほかからは起動できない
        allowed_origins: [`chrome-extension://${extensionId(key)}/`],
      },
      null,
      2,
    );
  if (platform === 'win32') {
    const [starter, path] = [win32.join(home, 'host.bat'), win32.join(home, 'host.json')];
    return {
      files: [
        // バッチファイルでは % が変数の印になる。日本語のユーザー名を含むパスは、UTF-8 に切り替えてから読ませる
        {
          path: starter,
          text: `@echo off\r\nchcp 65001 >nul\r\n"${node.replaceAll('%', '%%')}" "%~dp0host.mjs"\r\n`,
        },
        { path, text: manifest(starter) },
      ],
      commands: places.map((place) => [
        'reg',
        ...['add', place, '/ve', '/t', 'REG_SZ', '/d', path, '/f'],
      ]),
      gone: [],
      undo: places.map((place) => ['reg', 'delete', place, '/f']),
    };
  }
  const starter = posix.join(home, 'host.sh');
  const quoted = (path) => `'${path.replaceAll("'", "'\\''")}'`;
  const registered = places.map((place) => posix.join(place, `${NAME}.json`));
  return {
    files: [
      {
        path: starter,
        text: `#!/bin/sh\nexec ${quoted(node)} ${quoted(posix.join(home, 'host.mjs'))}\n`,
        mode: 0o700,
      },
      ...registered.map((path) => ({ path, text: manifest(starter) })),
    ],
    commands: [],
    gone: registered,
    undo: [],
  };
}
