import { createServer, type Server } from 'node:http';
import { buffer } from 'node:stream/consumers';
import {
  type ContentReading,
  type DrawnImage,
  isReadableContentType,
  isShrinkableContentType,
  normalizeContentText,
} from '@knowledge/core';
import type { WorkerContentReader } from './pdf.js';

/** 読んだ結果を送る形。表紙は base64 の文字にする */
export type ReadingMessage = Pick<ContentReading, 'text'> & {
  pdf: { pageCount: number; cover: ImageMessage } | null;
};

/** 描いた画像を送る形 */
export type ImageMessage = { base64: string; width: number; height: number };

const toImageMessage = ({ bytes, width, height }: DrawnImage): ImageMessage => ({
  base64: Buffer.from(bytes).toString('base64'),
  width,
  height,
});

/** 写真を小さくする幅を書くヘッダー */
export const SHRINK_WIDTH_HEADER = 'x-shrink-width';

const toReadingMessage = (reading: ContentReading | null): ReadingMessage | null =>
  reading && {
    // 記録しない後ろの文字は送らない（応答の大きさにも上限ができる）
    text: normalizeContentText(reading.text),
    pdf: reading.pdf && {
      pageCount: reading.pdf.pageCount,
      cover: toImageMessage(reading.pdf.cover),
    },
  };

/** 読めないファイルに返す状態 */
export const UNREADABLE_STATUS = 422;

/**
 * 添付ファイルの中身を読むサーバー。種類を content-type に書いて中身を POST すると、読んだ結果（ReadingMessage）を返す。
 * 写真なら、SHRINK_WIDTH_HEADER の幅に小さくしたもの（ImageMessage）を返す。
 * 読む部品（PDF とフォントと画像を解釈する、ネイティブのコードを含む）がファイルに乗っ取られても、DB・ストレージの鍵にも外のネットワークにも
 * 届かないよう、ジョブ処理とは別のコンテナで、秘密の値を渡さずに動かす（deploy/compose.yaml の reader）。
 * 1 度に 1 件だけ読む。reader はプロセス全体のメモリーの増え方で上限を見るので、重ねると、ほかのファイルの分まで数えてしまう
 */
export function createReaderServer(
  reader: Pick<WorkerContentReader, 'read' | 'shrink'>,
  onError: (error: unknown) => void,
): Server {
  let previous: Promise<unknown> = Promise.resolve();
  return createServer(async (request, response) => {
    const contentType = request.headers['content-type'] ?? '';
    const width = Number(request.headers[SHRINK_WIDTH_HEADER]);
    const open = isReadableContentType(contentType)
      ? async (bytes: Uint8Array) => toReadingMessage(await reader.read(bytes, contentType))
      : isShrinkableContentType(contentType) && Number.isInteger(width) && width > 0
        ? async (bytes: Uint8Array) => {
            const image = await reader.shrink(bytes, contentType, width);
            return image && toImageMessage(image);
          }
        : null;
    if (request.method !== 'POST' || open === null) {
      request.resume();
      response.writeHead(400).end();
      return;
    }
    const turn = previous.then(async () => {
      // 待つあいだに、送った側があきらめて接続を切った
      if (response.destroyed) return;
      const message = await open(await buffer(request));
      if (message === null) {
        response.writeHead(UNREADABLE_STATUS).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(message));
    });
    previous = turn.catch((error) => {
      if (response.destroyed) return;
      onError(error);
      response.writeHead(500).end();
    });
  });
}
