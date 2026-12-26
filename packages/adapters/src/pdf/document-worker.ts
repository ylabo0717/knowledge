import { parentPort, workerData } from 'node:worker_threads';
import { OfficeParser } from 'officeparser';
import { toMarkdown } from './office-text.ts';
import { decodePlainText } from './plain-text.ts';

/**
 * worker スレッドで動く、Office ファイル（docx・pptx）・HTML・テキストを読む本体。WorkerContentReader（pdf.ts）が 1 件ごとに、
 * ファイルの種類（workerData）を渡して起動し、中身を送ると、文字を返す。読めなければ null を返す。
 * マクロと HTML の中のスクリプトは動かさず、外部とは通信しない。画像の文字は読まない（OCR はしない）。
 * Node が型を取り除いてそのまま読むので、TypeScript だけの書き方（enum など）は使わない
 */

/** officeparser に教える形式。HTML は中身から見分けられないので、いつも渡す */
const FORMATS = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/html': 'html',
} as const;

async function read(bytes: Uint8Array, contentType: string): Promise<string> {
  if (contentType === 'text/plain') return decodePlainText(bytes);
  // 圧縮した中身を広げる量とセルの数の上限（decompressionLimits）は、officeparser の既定（512 MiB・100 万セルなど）のまま。超えると例外になる
  const { content } = await OfficeParser.parseOffice(Buffer.from(bytes), {
    fileType: FORMATS[contentType as keyof typeof FORMATS],
    allowRemoteAssets: false,
    ignoreComments: true,
    ignoreHeadersAndFooters: true,
    ignoreSlideMasters: true,
    ignorePageGeometry: true,
    ignoreInternalLinks: true,
  });
  return toMarkdown(content);
}

const port = parentPort;
if (port === null) throw new Error('worker スレッドとして起動してください');
port.on('message', async (bytes: Uint8Array) => {
  try {
    // NUL（U+0000）は文字ではなく、PostgreSQL の text にも入らない（入れると保存が失敗する）ので除く
    const text = (await read(bytes, workerData as string)).replaceAll('\u0000', '');
    port.postMessage({ text, pdf: null });
  } catch {
    // 壊れているファイル、上限を超えるファイルは読めない
    port.postMessage(null);
  }
});
port.postMessage('ready');
