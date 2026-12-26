import { createServer, type Server } from 'node:http';
import {
  type ContentReader,
  type ContentReading,
  isReadableContentType,
  normalizeContentText,
} from '@knowledge/core';

/** 読んだ結果を送る形。表紙は base64 の文字にする */
export type ReadingMessage = Pick<ContentReading, 'text'> & {
  pdf: { pageCount: number; cover: { base64: string; width: number; height: number } } | null;
};

/** 読めないファイルに返す状態 */
export const UNREADABLE_STATUS = 422;

/**
 * 添付ファイルの中身を読むサーバー。種類を content-type に書いて中身を POST すると、読んだ結果（ReadingMessage）を返す。
 * 読む部品（PDF とフォントと画像を解釈する、ネイティブのコードを含む）がファイルに乗っ取られても、DB・ストレージの鍵にも外のネットワークにも
 * 届かないよう、ジョブ処理とは別のコンテナで、秘密の値を渡さずに動かす（deploy/compose.yaml の reader）。
 * 1 度に 1 件だけ読む。reader はプロセス全体のメモリーの増え方で上限を見るので、重ねると、ほかのファイルの分まで数えてしまう
 */
export function createReaderServer(
  reader: ContentReader,
  onError: (error: unknown) => void,
): Server {
  let previous: Promise<unknown> = Promise.resolve();
  return createServer(async (request, response) => {
    const contentType = request.headers['content-type'] ?? '';
    if (request.method !== 'POST' || !isReadableContentType(contentType)) {
      request.resume();
      response.writeHead(400).end();
      return;
    }
    const turn = previous.then(async () => {
      // 待つあいだに、送った側があきらめて接続を切った
      if (response.destroyed) return;
      const chunks: Uint8Array[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const reading = await reader.read(new Uint8Array(Buffer.concat(chunks)), contentType);
      if (reading === null || reading === 'interrupted') {
        response.writeHead(UNREADABLE_STATUS).end();
        return;
      }
      const message: ReadingMessage = {
        // 記録しない後ろの文字は送らない（応答の大きさにも上限ができる）
        text: normalizeContentText(reading.text),
        pdf: reading.pdf && {
          pageCount: reading.pdf.pageCount,
          cover: {
            base64: Buffer.from(reading.pdf.cover.bytes).toString('base64'),
            width: reading.pdf.cover.width,
            height: reading.pdf.cover.height,
          },
        },
      };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(message));
    });
    previous = turn.catch((error) => {
      if (response.destroyed) return;
      onError(error);
      response.writeHead(500).end();
    });
  });
}
