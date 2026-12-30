import { ReadableStream as NodeReadableStream } from 'node:stream/web';

/** 受け取る側が求めるたびに、次の 1 つだけを読んで送る。応答に渡せるよう、同じものをブラウザーと共通の型で返す（そちらの型には from がない） */
export const streamOf = (pieces: AsyncIterable<Uint8Array>) =>
  NodeReadableStream.from(pieces) as ReadableStream<Uint8Array>;
