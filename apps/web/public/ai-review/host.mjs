// Chrome と Edge が、拡張に頼まれたときに起動する連携プログラム（Native Messaging）。
// 標準入力から 1 件受け、標準出力に答えて終わる。常駐しない。
// 利用者の PC に入れたものを直すのは難しいので、ここと拡張では中身を判断せず、依頼の状態は knowledge に任せる

import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as tls from 'node:tls';
import { answer } from './review.mjs';

/** CLI を止めるまでの時間。knowledge の依頼の期限（15 分）より前に、止めたことを届けられるようにする */
const TIME_LIMIT_MS = 10 * 60 * 1000;

/** Native Messaging の 1 件。長さ（4 バイト。CPU の並びだが、Chrome の動く CPU はどれもリトルエンディアン）と JSON */
async function receive() {
  let bytes = Buffer.alloc(0);
  while (bytes.length < 4 || bytes.length < 4 + bytes.readUInt32LE(0)) {
    const chunk = process.stdin.read();
    if (chunk) bytes = Buffer.concat([bytes, chunk]);
    else await Promise.race([once(process.stdin, 'readable'), once(process.stdin, 'end')]);
    if (!chunk && process.stdin.readableEnded) process.exit(0);
  }
  return JSON.parse(bytes.toString('utf8', 4, 4 + bytes.readUInt32LE(0)));
}

const config = JSON.parse(readFileSync(join(import.meta.dirname, 'config.json'), 'utf8'));
// 画面から起動した Chrome の PATH には、CLI も Node.js もないことが多い。入れたときの PATH で探す
process.env.PATH = config.path;

// 組織の認証局で出した証明書は、OS には入っていても、Node.js は既定では信用しない。古い Node.js にはこの口がない
if (tls.setDefaultCACertificates) {
  tls.setDefaultCACertificates([
    ...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]),
  ]);
}

const message = await receive();
// 標準入力が閉じたら、ブラウザーが終わったか、拡張が止まった。CLI だけを残さない
const gone = new AbortController();
process.stdin.on('end', () => gone.abort());
// PC を終わらせるときも、一時フォルダーに写したログインの記録を残さない
process.on('SIGTERM', () => gone.abort());
process.stdin.resume();
const reply = Buffer.from(
  JSON.stringify(
    await answer(
      message,
      config,
      AbortSignal.any([gone.signal, AbortSignal.timeout(TIME_LIMIT_MS)]),
    ),
  ),
);
const length = Buffer.alloc(4);
length.writeUInt32LE(reply.length);
// 読む側がいなくなっていても、結果は knowledge に届けてある
process.stdout.on('error', () => process.exit(0));
process.stdout.write(Buffer.concat([length, reply]), () => process.exit(0));
