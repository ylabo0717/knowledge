import { isDefinedError, type ORPCError } from '@orpc/client';
import type { Words } from '../i18n/words';
import type { ApiToken } from './api';
import type { ApiErrorText } from './api-error-message';
import { requestFailure } from './request-failure';

/** API トークンの管理の画面での、トークンの見せ方 */

type Scopes = ApiToken['scopes'];

/**
 * 発行の画面で選ぶ権限（説明の文言は TokenPermission の full）。admin は、管理者にだけ出す。
 * 修正提案（notes:suggest）は notes:draft と notes:write に含まれないので、広い権限を選んだら一緒に付ける
 */
export const PERMISSIONS: {
  value: 'read' | 'suggest' | 'draft' | 'write' | 'usage' | 'usage-read';
  scopes: Scopes;
  admin?: true;
}[] = [
  { value: 'read', scopes: ['notes:read'] },
  { value: 'suggest', scopes: ['notes:suggest'] },
  { value: 'draft', scopes: ['notes:draft', 'notes:suggest'] },
  { value: 'write', scopes: ['notes:write', 'notes:suggest'] },
  { value: 'usage', scopes: ['usage:read'], admin: true },
  { value: 'usage-read', scopes: ['usage:read', 'notes:read'], admin: true },
];

/** 発行できなかったわけ。応答が届かなければ、発行できているかもしれないので、一覧で確かめてもらう。権限がないと断られるのは統計のトークンだけなので、そのことを伝える */
export function issueErrorText(
  error: ORPCError<string, unknown> | Error,
  t: Words<'IssueToken'>,
  errorText: ApiErrorText,
): string {
  return requestFailure(error, t('unsettled'), () => {
    if (!isDefinedError(error)) return t('failed');
    return error.code === 'FORBIDDEN' ? t('usageAdminOnly') : errorText(error);
  }).message;
}

/** 権限の表示。書き込み可（notes:write）は下書きまで（notes:draft）を、下書きまでと修正提案まで（notes:suggest）は読み取りを含む */
export function permissionLabel(scopes: Scopes, t: Words<'TokenPermission'>): string {
  const usage = scopes.includes('usage:read');
  if (scopes.includes('notes:write')) return t(usage ? 'short.write-usage' : 'short.write');
  if (scopes.includes('notes:draft')) return t(usage ? 'short.draft-usage' : 'short.draft');
  if (scopes.includes('notes:suggest')) return t(usage ? 'short.suggest-usage' : 'short.suggest');
  if (scopes.includes('notes:read')) return t(usage ? 'short.read-usage' : 'short.read');
  return t('short.usage');
}

/** ノートか下書きを書き込めるか */
export const canWriteNotes = (scopes: Scopes): boolean =>
  scopes.includes('notes:write') || scopes.includes('notes:draft');

/** 有効期限が切れているか。API と同じく、期限ちょうどから使えない */
export function isExpired(token: Pick<ApiToken, 'expiresAt'>, now: Date): boolean {
  return token.expiresAt !== null && new Date(token.expiresAt) <= now;
}
