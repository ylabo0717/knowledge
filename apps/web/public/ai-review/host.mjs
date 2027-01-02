// Chrome と Edge が、拡張に頼まれたときに起動する連携プログラム（Native Messaging）。
// 標準入力から 1 件受け、標準出力に答えて終わる。常駐しない。
// 利用者の PC に入れたものを直すのは難しいので、ここと拡張では中身を判断せず、依頼の状態は knowledge に任せる

import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as tls from 'node:tls';
import { answer } from './review.mjs';

/** CLI を止めるまでの時間。knowledge の依頼の期限（15 分）より前に、止めたことを届けられるようにする */
const TIME_LIMIT_MS = 10 * 60 * 1000;

/** Native Messaging の 1 件。長さ（4 バイト。CPU の並びだが、Chrome の動く CPU はどれもリトルエンディアン）と JSON */
async function receive() {
  let bytes = Buffer.alloc(0);
  // 受けたあとも、標準入力が閉じるのを見張るので、閉じない
  for await (const chunk of process.stdin.iterator({ destroyOnReturn: false })) {
    bytes = Buffer.concat([bytes, chunk]);
    const end = bytes.length < 4 ? Number.POSITIVE_INFINITY : 4 + bytes.readUInt32LE(0);
    if (bytes.length >= end) return JSON.parse(bytes.toString('utf8', 4, end));
  }
  process.exit(0);
}

const config = JSON.parse(readFileSync(join(import.meta.dirname, 'config.json'), 'utf8'));
// 画面から起動した Chrome には、シェルの設定が届かない。PATH に CLI も Node.js もないことが多いので、入れたときのものを使う。
// プロキシーが効くのは CLI だけで、knowledge へは直につなぐ（起動したあとの Node.js 22 に、fetch のプロキシーを変える口がない）
Object.assign(process.env, config.env);

/** NODE_EXTRA_CA_CERTS の証明書。Node.js は起動するときにしか見ないので、ここで読む。読めないファイルは、Node.js と同じように無視する */
function extraCertificates() {
  try {
    const text = readFileSync(process.env.NODE_EXTRA_CA_CERTS, 'utf8');
    const found = text.match(/-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----/gs) ?? [];
    return found.map((certificate) => new X509Certificate(certificate).toString());
  } catch {
    return [];
  }
}

// 組織の認証局で出した証明書は、OS には入っていても、Node.js は既定では信用しない。古い Node.js にはこの口がない
if (tls.setDefaultCACertificates) {
  tls.setDefaultCACertificates([
    ...new Set([
      ...tls.getCACertificates('default'),
      ...tls.getCACertificates('system'),
      ...extraCertificates(),
    ]),
  ]);
}

const message = await receive();
// 標準入力が閉じたら、ブラウザーが終わったか、拡張が止まった。CLI だけを残さない
const stopper = new AbortController();
process.stdin.on('end', () => stopper.abort());
// PC を終わらせるときも、一時フォルダーに写したログインの記録を残さない
process.on('SIGTERM', () => stopper.abort());
// AbortSignal.timeout と any の組み合わせは、古い Node.js 22 では回収されて、止まらないことがある
setTimeout(() => stopper.abort(new DOMException('', 'TimeoutError')), TIME_LIMIT_MS);
process.stdin.resume();
const reply = Buffer.from(JSON.stringify(await answer(message, config, stopper.signal)));
const length = Buffer.alloc(4);
length.writeUInt32LE(reply.length);
// 読む側がいなくなっていても、結果は knowledge に届けてある
process.stdout.on('error', () => process.exit(0));
process.stdout.write(Buffer.concat([length, reply]), () => process.exit(0));
