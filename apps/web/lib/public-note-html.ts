import 'server-only';
import { ORPCError } from '@orpc/client';
import { cacheLife } from 'next/cache';
import { API_PREFIX, createApiClient } from './api';
import { apiOrigin } from './api-origin';

/**
 * 公開ノートの公開中の版の変換済みの HTML を、「ノート ID＋公開中の版の番号」をキーに人をまたいで共有するキャッシュに載せる。
 * 公開するたびに版の番号が変わるのでキーが変わり、無効化は要らない。
 * 読めるかは、呼ぶ側が本人の Cookie での取得で確かめてから呼ぶ。キャッシュの中では Cookie を使えないので、
 * 画面サーバーの秘密の値（WEB_READER_SECRET）で読む。
 *
 * その間にノートが公開し直されて版の番号が食い違ったときと、非公開になって読めないときは null を返す。
 * 呼ぶ側は本人の Cookie で本文を取り直す
 */
export async function publicNoteHtml(id: string, revision: number): Promise<string | null> {
  'use cache';
  cacheLife('max');
  const secret = process.env.WEB_READER_SECRET;
  if (!secret) throw new Error('WEB_READER_SECRET が設定されていません');
  const reader = createApiClient(`${apiOrigin()}${API_PREFIX}`, {
    authorization: `Bearer ${secret}`,
  });
  try {
    const note = await reader.notes.getPublicHtml({ id });
    return note.revision === revision ? note.html : null;
  } catch (error) {
    if (error instanceof ORPCError && error.defined && error.code === 'NOT_FOUND') return null;
    throw error;
  }
}
