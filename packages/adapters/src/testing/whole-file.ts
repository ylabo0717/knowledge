import type { FileBody } from '@knowledge/core';

/** 少しずつ読むファイルの中身を、つないで返す */
export async function wholeFile(body: FileBody): Promise<Uint8Array> {
  const bytes: number[] = [];
  for await (const piece of body.pieces()) bytes.push(...piece);
  return Uint8Array.from(bytes);
}
