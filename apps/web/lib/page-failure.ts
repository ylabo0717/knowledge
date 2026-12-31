import { getLogger } from '@knowledge/logger';
import { ORPCError } from '@orpc/client';

/** 見つからない画面にする、契約のエラーのコード（ノート・人・ファイル・本・使い方のページ・依頼が見つからない） */
const notFoundCodes = new Set([
  'NOT_FOUND',
  'USER_NOT_FOUND',
  'ATTACHMENT_NOT_FOUND',
  'BOOK_NOT_FOUND',
  'MANUAL_PAGE_NOT_FOUND',
  'REQUEST_NOT_FOUND',
]);

/**
 * ページの表示に要る API の取得が失敗したときの扱い。login はログインが切れた（ログインし直させる）、
 * not-found はノート・人・ファイル・本が読めない・ない（見つからない画面にする）、other は API の不調や通信の失敗などそのほか。
 * 契約に定義したエラー（ResponseValidationPlugin が defined を付ける）だけを見分ける
 */
export function pageFailure(error: unknown): 'login' | 'not-found' | 'other' {
  if (error instanceof ORPCError && error.defined) {
    if (error.code === 'UNAUTHORIZED') return 'login';
    if (notFoundCodes.has(error.code)) return 'not-found';
  }
  return 'other';
}

/**
 * ページの一部の欄の中身（読む画面の本文の下のコメント・このノートへのリンク、一覧のカードのブックマークの状態）。
 * 取れなかったときは、そのほかの失敗なら投げずに null を返し、その欄だけを出さないか読み込み直させる（本文や一覧は出したまま）。ログインが切れた・読めなくなったときは欄で受けずに投げ、
 * ページの扱い（ログインし直す・見つからない画面）に任せる
 */
export async function sectionData<T>(result: Promise<T>): Promise<T | null> {
  try {
    return await result;
  } catch (error) {
    if (pageFailure(error) !== 'other') throw error;
    getLogger(['web', 'page']).warn('ページの一部を読み込めませんでした', { error });
    return null;
  }
}
