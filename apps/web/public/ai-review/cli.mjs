// CLI を探して、動かして、止める。Windows だけ違うことは、このファイルに集める
import { spawn } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

const windows = process.platform === 'win32';

/**
 * npm と pnpm が Windows に置く .cmd が動かすもの。.cmd はシェルを通さないと動かせず、引数の中の記号がシェルに読まれるので、
 * 中に書いてある本体（.js か .exe）を直に動かす
 */
export function shimTarget(shim, folder) {
  const [, path] =
    [...shim.matchAll(/"%(?:~dp0|dp0%)\\([^"]+\.(?:[cm]?js|exe))"/gi)].findLast(
      ([, target]) => target.toLowerCase() !== 'node.exe',
    ) ?? [];
  if (!path) return null;
  const target = join(folder, ...path.split('\\'));
  return /\.exe$/i.test(target)
    ? { file: target, args: [] }
    : { file: process.execPath, args: [target] };
}

const runnable = (file) => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** PATH にある CLI の動かし方。なければ null。いまのフォルダーにある同じ名前のものを動かさないよう、絶対パスの所だけを探す */
export function find(command) {
  for (const folder of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    if (!windows) {
      if (runnable(join(folder, command))) return { file: join(folder, command), args: [] };
      continue;
    }
    if (runnable(join(folder, `${command}.exe`))) {
      return { file: join(folder, `${command}.exe`), args: [] };
    }
    const shim = join(folder, `${command}.cmd`);
    const target = runnable(shim) && shimTarget(readFileSync(shim, 'utf8'), folder);
    if (target) return target;
  }
  return null;
}

/** CLI が動かしたものも残さずに止める */
function stop({ pid }) {
  if (windows) {
    const kill = ['/pid', String(pid), '/T', '/F'];
    // 止められなくても、止めたことは knowledge に届ける
    spawn('taskkill', kill, { stdio: 'ignore', windowsHide: true }).on('error', () => {});
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // もう終わっている
  }
}

/** CLI を 1 回動かし、終わるまで待つ。signal で止めたら、その理由で失敗する */
export async function run({ file, args }, { input = '', cwd, env, signal }) {
  signal.throwIfAborted();
  const child = spawn(file, args, {
    cwd,
    env: { ...process.env, ...env },
    // まとめて止められるよう、CLI を先頭にした組にする
    detached: !windows,
    windowsHide: true,
  });
  const onAbort = () => stop(child);
  signal.addEventListener('abort', onAbort);
  const output = { stdout: [], stderr: [] };
  child.stdout.on('data', (chunk) => output.stdout.push(chunk));
  child.stderr.on('data', (chunk) => output.stderr.push(chunk));
  // 読み切らずに終わる CLI がある（ログインしていないときなど）。わけは出力で分かる
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  try {
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    signal.throwIfAborted();
    const text = (chunks) => Buffer.concat(chunks).toString('utf8');
    return { code, stdout: text(output.stdout), stderr: text(output.stderr) };
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
