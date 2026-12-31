import type { SessionViewer, TokenViewer, Viewer } from '../domain/note.js';
import {
  type ApiToken,
  type ApiTokenSummary,
  effectiveScopes,
  hasScope,
  isUsable,
  REVOKED_TOKEN_LISTED_DAYS,
  type RevokedToken,
  shouldMarkUsed,
  type TokenScope,
} from '../domain/token.js';
import type { ApiTokenRepository, Clock } from '../ports/index.js';

/**
 * Bearer に付いてきた秘密の値でトークンを確かめる。
 * 使えるトークンなら、持ち主の Viewer（トークンの ID とスコープ付き）を返す。使えなければ null。
 * トークンには管理者の権限を付けないので、持ち主の役割は渡さず、いま使えるスコープだけを渡す。
 * 使えたら最終利用を記録する。要求のたびに行を書かないよう、前の記録から 1 分たつまでは書き直さない
 */
export async function authenticateToken(
  deps: { tokens: Pick<ApiTokenRepository, 'findBySecret' | 'markUsed'>; clock: Clock },
  secret: string,
): Promise<Viewer | null> {
  const token = await deps.tokens.findBySecret(secret);
  const now = deps.clock.now();
  if (token === null || !isUsable(token, now)) return null;
  if (shouldMarkUsed(token.lastUsedAt, now)) await deps.tokens.markUsed(token.id, now);
  return {
    kind: 'token',
    userId: token.user.id,
    tokenId: token.id,
    scopes: effectiveScopes(token),
  };
}

/** 一時 URL を使える時間。画像を何枚か続けて送るか、大きなファイルを受け取り始められる長さにする */
const TEMPORARY_URL_TTL_MS = 10 * 60 * 1000;

/** viewer のトークンで作るもの（一時 URL・依頼）を、いまから ttlMs のあいだ使えるようにする期限。トークンの期限が切れるとそれも使えなくなるので、トークンの期限より後にしない */
export async function usableUntil(
  deps: { tokens: Pick<ApiTokenRepository, 'listActive'>; clock: Clock },
  viewer: TokenViewer,
  ttlMs: number,
): Promise<Date> {
  const tokens = await deps.tokens.listActive(viewer.userId);
  const tokenExpiresAt = tokens.find(({ id }) => id === viewer.tokenId)?.expiresAt;
  const latest = new Date(deps.clock.now().getTime() + ttlMs);
  return tokenExpiresAt && tokenExpiresAt < latest ? tokenExpiresAt : latest;
}

/** 一時 URL を開いた人。発行に使ったトークンが、いまは使えないか（失効・期限切れ・持ち主が無効）、scope を持たなければ null */
function temporaryUrlViewer(token: ApiToken, now: Date, scope: TokenScope): TokenViewer | null {
  if (!isUsable(token, now)) return null;
  const scopes = effectiveScopes(token);
  if (!hasScope(scopes, scope)) return null;
  return { kind: 'token', userId: token.user.id, tokenId: token.id, scopes };
}

/**
 * viewer のトークンの持ち主としてファイルをアップロードするためだけの、一時的な秘密の値を発行する。
 * MCP でつないだ AI は、つなぐのに使っているトークンの値を知らないので、代わりにこの値を入れた URL へファイルを送る
 */
export async function issueUploadSecret(
  deps: { tokens: Pick<ApiTokenRepository, 'createUploadSecret' | 'listActive'>; clock: Clock },
  viewer: TokenViewer,
): Promise<{ secret: string; expiresAt: Date }> {
  const expiresAt = await usableUntil(deps, viewer, TEMPORARY_URL_TTL_MS);
  return { secret: await deps.tokens.createUploadSecret(viewer.tokenId, expiresAt), expiresAt };
}

/** アップロード用の秘密の値を確かめ、発行に使ったトークンの Viewer を返す。値の期限が切れたか、いまは下書きを書けなければ null */
export async function authenticateUploadSecret(
  deps: { tokens: Pick<ApiTokenRepository, 'findByUploadSecret'>; clock: Clock },
  secret: string,
): Promise<TokenViewer | null> {
  const now = deps.clock.now();
  const token = await deps.tokens.findByUploadSecret(secret, now);
  return token && temporaryUrlViewer(token, now, 'notes:draft');
}

/**
 * viewer のトークンの持ち主として path のファイル 1 つを読むためだけの、一時的な秘密の値を発行する。
 * 大きなファイルや全文を AI に読ませずに、手元のファイルとして受け取るのに使う。読めるかは、受け取るときに確かめる
 */
export async function issueDownloadSecret(
  deps: { tokens: Pick<ApiTokenRepository, 'createDownloadSecret' | 'listActive'>; clock: Clock },
  viewer: TokenViewer,
  path: string,
): Promise<{ secret: string; expiresAt: Date }> {
  const expiresAt = await usableUntil(deps, viewer, TEMPORARY_URL_TTL_MS);
  const secret = await deps.tokens.createDownloadSecret(viewer.tokenId, path, expiresAt);
  return { secret, expiresAt };
}

/** ダウンロード用の秘密の値を確かめ、発行に使ったトークンの Viewer と、読めるパスを返す。値の期限が切れたか、いまは読めなければ null */
export async function authenticateDownloadSecret(
  deps: { tokens: Pick<ApiTokenRepository, 'findByDownloadSecret'>; clock: Clock },
  secret: string,
): Promise<{ viewer: TokenViewer; path: string } | null> {
  const now = deps.clock.now();
  const found = await deps.tokens.findByDownloadSecret(secret, now);
  const viewer = found && temporaryUrlViewer(found.token, now, 'notes:read');
  return viewer && { viewer, path: found.path };
}

/*
 * トークンの発行・一覧・失効は画面のログインのセッションからだけ受け付ける（SessionViewer しか受け取らない）。
 * トークンから許すと、漏れた読み取りのトークンで書き込みのトークンを作れてしまう
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** トークンの発行の要求 */
export interface TokenRequest {
  name: string;
  scopes: TokenScope[];
  /** 発行した時刻から数えた有効期限の日数。null なら期限なし */
  expiresInDays: number | null;
}

/**
 * 本人のトークンを発行する。秘密の値を返すのはこのときだけ。利用の統計を読むスコープ（usage:read）は、管理者にだけ発行する。
 * session は viewer を確かめたセッションの秘密の値。確かめたあとに失効していれば signed_out
 */
export async function issueToken(
  deps: { tokens: ApiTokenRepository; clock: Clock },
  viewer: SessionViewer,
  session: string,
  request: TokenRequest,
): Promise<{ token: ApiTokenSummary; secret: string } | 'forbidden' | 'signed_out'> {
  if (request.scopes.includes('usage:read') && viewer.role !== 'admin') return 'forbidden';
  const now = deps.clock.now();
  const scopes = [...new Set(request.scopes)];
  const expiresAt =
    request.expiresInDays === null
      ? null
      : new Date(now.getTime() + request.expiresInDays * DAY_MS);
  const created = await deps.tokens.create(
    { userId: viewer.userId, name: request.name, scopes, createdAt: now, expiresAt },
    session,
  );
  if (created === null) return 'signed_out';
  const { id, secret } = created;
  return {
    token: { id, name: request.name, scopes, createdAt: now, lastUsedAt: null, expiresAt },
    secret,
  };
}

/**
 * 本人の失効していないトークン（期限切れも含む）を作った日時の新しい順に、失効して REVOKED_TOKEN_LISTED_DAYS 日以内の
 * トークンを失効した日時の新しい順に返す
 */
export async function listTokens(
  deps: { tokens: Pick<ApiTokenRepository, 'listActive' | 'listRevoked'>; clock: Clock },
  viewer: SessionViewer,
): Promise<{ active: ApiTokenSummary[]; revoked: RevokedToken[] }> {
  const since = new Date(deps.clock.now().getTime() - REVOKED_TOKEN_LISTED_DAYS * DAY_MS);
  const [active, revoked] = await Promise.all([
    deps.tokens.listActive(viewer.userId),
    deps.tokens.listRevoked(viewer.userId, since),
  ]);
  return { active, revoked };
}

/** 本人のトークンを失効させる。もう失効していても revoked。ないか、ほかの人のトークンなら not_found */
export async function revokeToken(
  deps: { tokens: ApiTokenRepository; clock: Clock },
  viewer: SessionViewer,
  tokenId: string,
): Promise<'revoked' | 'not_found'> {
  const found = await deps.tokens.revoke(viewer.userId, tokenId, deps.clock.now());
  return found ? 'revoked' : 'not_found';
}
