import { parentPort, resourceLimits } from 'node:worker_threads';

/**
 * テスト用の worker スレッド。Markdown の変換（render-worker.ts）・秘密情報の検査（gitleaks-worker.ts）・
 * 添付ファイルを読む処理（pdf-worker.ts）の代わりに起動する。
 * 本文（添付ファイルならバイト列の文字）が BLOCK なら、止められるまでスレッドを止めたまま返さない（終わらない重い処理の代わり）。
 * OVERFLOW なら、変換が呼び出しのスタックを使い切ったときと同じ誤りで終わる。
 * HEAP と数なら、変換にその数（MB）のヒープが要る代わりで、スレッドの上限がそれより小さければ、使い切ったときと同じ誤りで終わる。
 * BROKEN なら、本文のせいではない想定外の誤りで終わる。
 * ほかの本文には、空の結果（添付ファイルなら読めなかったときの null）をすぐ返す。時間で競わせずに、時間切れとほかの処理が待たされないことを確かめるために使う。
 * Node が型を取り除いてそのまま読むので、TypeScript だけの書き方と相対パスの import は使わない
 */
const port = parentPort;
if (port === null) throw new Error('worker スレッドとして起動してください');
port.on('message', (message: string | { markdown: string } | Uint8Array) => {
  const text =
    typeof message === 'string'
      ? message
      : message instanceof Uint8Array
        ? String.fromCharCode(...message)
        : message.markdown;
  if (text === 'BLOCK') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  if (text === 'OVERFLOW') throw new RangeError('Maximum call stack size exceeded');
  const heap = /^HEAP (\d+)$/.exec(text)?.[1];
  if (heap !== undefined && Number(heap) > (resourceLimits.maxOldGenerationSizeMb ?? Infinity)) {
    throw Object.assign(new Error('Worker terminated due to reaching memory limit'), {
      code: 'ERR_WORKER_OUT_OF_MEMORY',
    });
  }
  if (text === 'BROKEN') throw new Error('想定外の誤り');
  if (message instanceof Uint8Array) port.postMessage(null);
  else if (typeof message === 'string') port.postMessage([]);
  else port.postMessage({ html: '', tags: [], links: [], headings: [] });
});
port.postMessage('ready');
