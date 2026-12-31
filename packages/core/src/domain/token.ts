/**
 * AI やスクリプトが使う API トークン。
 */

import type { UserRole } from './user.js';

export type TokenScope =
  'notes:read' | 'notes:suggest' | 'notes:draft' | 'notes:write' | 'usage:read';

/** 保存されているトークン。認証に使う。秘密の値は持たない */
export interface ApiToken {
  id: string;
  user: { id: string; disabled: boolean; role: UserRole };
  scopes: TokenScope[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  /** 最後に使った時刻。まだ使っていなければ null */
  lastUsedAt: Date | null;
}

/** 持ち主に見せるトークン（一覧と発行の結果）。秘密の値は持たない */
export interface ApiTokenSummary {
  id: string;
  /** 持ち主が付けた名前。どこで使うトークンかを見分けるのに使う */
  name: string;
  scopes: TokenScope[];
  createdAt: Date;
  /** 最後に使った時刻。まだ使っていなければ null */
  lastUsedAt: Date | null;
  /** 有効期限。null なら期限なし */
  expiresAt: Date | null;
}

/** 失効したトークン（持ち主に見せる） */
export interface RevokedToken extends ApiTokenSummary {
  revokedAt: Date;
}

/** 失効したトークンを一覧に出しておく日数。トークンが漏れたら、先に失効させてから書き込みを戻せるようにするため */
export const REVOKED_TOKEN_LISTED_DAYS = 30;

/**
 * 各スコープで許される操作。書き込み可（notes:write）は下書きまで（notes:draft）を、下書きまでは読み取りを含む。
 * 下書きへの提案（notes:suggest）は読み取りを含む。もうある書き込みのトークンにできることを黙って増やさないよう、ほかのスコープには含めない。
 * 利用の統計（usage:read）は、ノートの読み取りを含まない
 */
const GRANTS: Record<TokenScope, readonly TokenScope[]> = {
  'notes:read': ['notes:read'],
  'notes:suggest': ['notes:read', 'notes:suggest'],
  'notes:draft': ['notes:read', 'notes:draft'],
  'notes:write': ['notes:read', 'notes:draft', 'notes:write'],
  'usage:read': ['usage:read'],
};

/** 保存されている文字列が、知っているスコープか */
export function isTokenScope(value: string): value is TokenScope {
  return Object.hasOwn(GRANTS, value);
}

export function hasScope(scopes: readonly TokenScope[], required: TokenScope): boolean {
  return scopes.some((scope) => GRANTS[scope].includes(required));
}

/** 持ち主がいま使えるスコープ。usage:read は管理者にしか発行しないが、発行したあとに管理者から外れた人にも使わせない */
export const effectiveScopes = ({ scopes, user }: Pick<ApiToken, 'scopes' | 'user'>) =>
  scopes.filter((scope) => scope !== 'usage:read' || user.role === 'admin');

/** 使えるトークンか。失効していない、期限（expiresAt ちょうどから使えない）が切れていない、持ち主が無効でない */
export function isUsable(token: ApiToken, now: Date): boolean {
  if (token.revokedAt !== null || token.user.disabled) return false;
  return token.expiresAt === null || now < token.expiresAt;
}

/** 最終利用を記録する細かさ。要求のたびに行を書かないよう、前の記録からこれだけたつまでは書き直さない */
export const TOKEN_LAST_USED_INTERVAL_MS = 60 * 1000;

/** 使ったトークンの最終利用を now に書き直すか。まだ記録がないか、前の記録から TOKEN_LAST_USED_INTERVAL_MS 以上たっていれば書く */
export function shouldMarkUsed(lastUsedAt: Date | null, now: Date): boolean {
  return lastUsedAt === null || now.getTime() - lastUsedAt.getTime() >= TOKEN_LAST_USED_INTERVAL_MS;
}
