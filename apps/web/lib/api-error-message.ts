import { IMAGE_MAX_BYTES, MIB, NOTE_RELATIONS_MAX } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import type { Words } from '../i18n/words';
import { formatBytes } from './file-cards';
import { isOtherUser } from './other-user';

/** API のエラーを、画面に出す説明にする関数 */
export type ApiErrorText = (error: ORPCError<string, unknown>) => string;

/** 大きすぎて断られたこと。要求の本文が大きすぎるとき（どの API でも起こる）は契約にない */
const tooLarge = (error: ORPCError<string, unknown>) => error.code === 'PAYLOAD_TOO_LARGE';

/** 大きすぎて断られたわけ。添付を送る API は、画像でないファイルのいまの上限（MiB）を添えるので、ファイルの上限を説明する */
function tooLargeText(t: Words<'ApiErrors'>, error: ORPCError<string, unknown>): string {
  const fileMax = (error.data as { fileMaxMib?: number } | null | undefined)?.fileMaxMib;
  return fileMax === undefined
    ? t('REQUEST_TOO_LARGE')
    : t('PAYLOAD_TOO_LARGE', { imageMax: IMAGE_MAX_BYTES / MIB, fileMax });
}

/** 1 人の合計の上限を超えて断られたわけ。いまの上限と合計を書く */
function overQuotaText(t: Words<'ApiErrors'>, error: ORPCError<string, unknown>): string {
  const { uploadQuotaGib, usedBytes } = error.data as { uploadQuotaGib: number; usedBytes: number };
  return t('UPLOAD_QUOTA_EXCEEDED', { quota: uploadQuotaGib, used: formatBytes(usedBytes) });
}

/** 読める人に選べない人がいて断られたわけ。まとめて送るので、だれを外せばよいかを書く */
function readersNotFoundText(t: Words<'ApiErrors'>, error: ORPCError<string, unknown>): string {
  const { handles } = error.data as { handles: string[] };
  return t('READERS_NOT_FOUND', { handles: handles.map((handle) => `@${handle}`).join(' ') });
}

/** 関係を付けられなかったわけ。画面からは 1 件ずつ付けるので、初めの 1 件だけを説明する */
function relationsRefusedText(t: Words<'ApiErrors'>, error: ORPCError<string, unknown>): string {
  const { problems } = error.data as { problems: { reason: string }[] };
  return t('RELATIONS_REFUSED', { reason: problems[0]?.reason ?? 'other' });
}

/** API のエラーの説明を code から引く。文言がない code なら、応答の説明（日本語）をそのまま出す */
export const apiErrorText =
  (t: Words<'ApiErrors'>): ApiErrorText =>
  (error) => {
    if (tooLarge(error)) return tooLargeText(t, error);
    if (isOtherUser(error)) return t('OTHER_USER');
    if (error.code === 'UPLOAD_QUOTA_EXCEEDED') return overQuotaText(t, error);
    if (error.code === 'READERS_NOT_FOUND') return readersNotFoundText(t, error);
    if (error.code === 'RELATIONS_REFUSED') return relationsRefusedText(t, error);
    if (error.code === 'TOO_MANY_RELATIONS') {
      return t('TOO_MANY_RELATIONS', { max: NOTE_RELATIONS_MAX });
    }
    const code = error.code as Parameters<typeof t.has>[0];
    if (!error.defined || !t.has(code)) return error.message;
    return t(code);
  };

/** 操作ができなかったときに画面に出す文を引く関数。error は投げられたもの、fallback は次にすることまで書いた文 */
export type ApiErrorMessage = (error: unknown, fallback: string) => string;

/**
 * 操作ができなかったときに画面に出す文。API が断ったわけが決まっていればそれを、
 * そのほか（届かない、サーバーの問題、想定していない入力）は fallback を出す。内部のわけや英語の状態の名前は出さない
 */
export const apiErrorMessage =
  (errorText: ApiErrorText): ApiErrorMessage =>
  (error, fallback) =>
    error instanceof ORPCError && (error.defined || tooLarge(error) || isOtherUser(error))
      ? errorText(error)
      : fallback;

/** 画面の言語で、API のエラーの説明を引く関数を返す。文言（ApiErrors）はレイアウトが渡す */
export function useApiErrorText(): ApiErrorText {
  const t = useTranslations('ApiErrors');
  return useMemo(() => apiErrorText(t), [t]);
}

/** 画面の言語で、操作ができなかったときに出す文を引く関数を返す */
export function useApiErrorMessage(): ApiErrorMessage {
  const errorText = useApiErrorText();
  return useMemo(() => apiErrorMessage(errorText), [errorText]);
}
