import { ORPCError } from '@orpc/client';
import type { Words } from '../i18n/words';
import type { ApiErrorText } from './api-error-message';
import { createSharedToggles } from './shared-toggles';

/** 画面（タブ）に 1 つの、ブックマークのボタン（一覧のカード、読む画面の本文の横と下）が共有する状態。on はブックマークしているか */
export const bookmarkStates = createSharedToggles();

/**
 * ブックマークを変えられなかったときに出す文と、ログインし直す案内を出すか。どれも直し方を添える。
 * 付ける・外すは何度送っても同じ結果になるので、届いたか分からないときも押し直せばよい
 */
export function bookmarkFailure(
  error: unknown,
  want: boolean,
  t: Words<'Bookmark'>,
  errorText: ApiErrorText,
): { message: string; relogin: boolean } {
  if (error instanceof ORPCError && error.status < 500) {
    if (error.status === 401) return { message: t('expired'), relogin: true };
    if (error.status === 404) return { message: t('unavailable'), relogin: false };
    return { message: errorText(error), relogin: false };
  }
  return { message: t(want ? 'saveFailed' : 'removeFailed'), relogin: false };
}

/**
 * 押したボタンの下に出す結果。押したボタンにだけ出し、同じノートのほかのボタンは押した状態だけをそろえる。
 * bookmarked は文を出したときの状態（保存したら true、外したら false、失敗なら押す前の状態）
 */
export type BookmarkFeedback =
  | { kind: 'none' }
  | { kind: 'saved'; bookmarked: true }
  | { kind: 'removed'; bookmarked: false }
  | { kind: 'failed'; message: string; login: string | null; bookmarked: boolean };

/** 出したときといまの状態が食い違う（同じノートのほかのボタンで変えた）文は古い。消して、あとで状態が戻っても出し直さない */
export function isStaleFeedback(
  feedback: BookmarkFeedback,
  bookmarked: boolean | undefined,
): boolean {
  return feedback.kind !== 'none' && feedback.bookmarked !== bookmarked;
}
