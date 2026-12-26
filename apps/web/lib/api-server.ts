import 'server-only';
import { ORPCError } from '@orpc/client';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { API_PREFIX, type ApiClient, createApiClient } from './api';
import { apiOrigin } from './api-origin';
import { loginPath } from './next-path';
import { pageFailure, sectionData } from './page-failure';

/**
 * サーバーコンポーネントから API を呼ぶクライアント。ブラウザーから届いた Cookie をそのまま渡すので、
 * API はログインした本人の要求として扱う。要求を読むので、呼ぶコンポーネントは <Suspense> の中に置く
 */
export async function serverApi(): Promise<ApiClient> {
  const cookie = (await headers()).get('cookie');
  return createApiClient(`${apiOrigin()}${API_PREFIX}`, cookie === null ? {} : { cookie });
}

/**
 * ページの表示に要る API の結果を返す。ログインしていなければログインの画面へ移し（戻り先は path）、
 * ノート・人・ファイルが見つからなければ 404 の画面にする（pageFailure）。ほかのエラーはそのまま投げる
 */
export async function forPage<T>(path: string, result: Promise<T>): Promise<T> {
  try {
    return await result;
  } catch (error) {
    const failure = pageFailure(error);
    if (failure === 'login') redirect(loginPath(path));
    if (failure === 'not-found') notFound();
    throw error;
  }
}

/**
 * 本文の下の欄（コメント・このノートへのリンク）の取得。本文を待たずに取り始め、欄の部品が <Suspense> の中で受け取る。
 * そのほかの失敗は null にして、その欄だけを読み込み直させる（sectionData）。ログインが切れた・読めなくなったときは、
 * forPage と同じくログインの画面か 404 の画面にする
 */
export function sectionForPage<T>(path: string, result: Promise<T>): Promise<T | null> {
  const section = forPage(path, sectionData(result));
  // 本文の取得が先に失敗して欄を描かなかったとき、ログインの画面・404 の画面への移動（投げる）を未処理の拒否にしない。
  // 欄を描くときは、同じ Promise を受け取って投げる
  section.catch(() => {});
  return section;
}

/** forPage と同じだが、ノートか本が見つからなければ 404 の画面にせず null を返す */
export function findForPage<T>(path: string, result: Promise<T>): Promise<T | null> {
  return forPage(
    path,
    result.catch((error: unknown) => {
      if (pageFailure(error) === 'not-found') return null;
      throw error;
    }),
  );
}

/** 管理者でないための失敗（403）か */
const isForbidden = (error: unknown) =>
  error instanceof ORPCError && error.defined && error.code === 'FORBIDDEN';

/** 管理画面の forPage。管理者でなければ（403）、画面があることも見せずに 404 の画面にする */
export function forAdminPage<T>(path: string, result: Promise<T>): Promise<T> {
  return forPage(
    path,
    result.catch((error: unknown) => {
      if (isForbidden(error)) notFound();
      throw error;
    }),
  );
}

/** 管理画面の 1 つの欄の取得。管理者でなければ forAdminPage と同じく 404 の画面に、そのほかの失敗は null にする（sectionData） */
export function sectionForAdminPage<T>(path: string, result: Promise<T>): Promise<T | null> {
  return forAdminPage(
    path,
    result.catch((error: unknown) => {
      if (isForbidden(error)) throw error;
      return sectionData<T>(Promise.reject(error));
    }),
  );
}
