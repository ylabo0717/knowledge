/**
 * AI やスクリプト（API トークン）からの依頼。トークンではできない操作を、本人が画面で確かめてから、本人のログインで実行する。
 */

/** 依頼してから、本人が実行できる時間。離席している人が気づいて開ける長さにする */
export const OPERATION_REQUEST_TTL_MS = 30 * 60 * 1000;
/** 実行を始めたあと、結果が書かれるのを待つ時間。過ぎたら、サーバーが途中で止まって結果が分からなくなったとみなす */
const RUN_LIMIT_MS = 10 * 60 * 1000;
/** 依頼を残しておく時間。結果には本人か管理者しか読めない内容が入るので、依頼した側が受け取れるだけ残して消す */
export const OPERATION_REQUEST_KEPT_MS = 2 * 60 * 60 * 1000;
/** 1 つのトークンについて残しておく依頼の数。読むだけのトークンでも依頼を書けるので、保存先を埋めさせない */
export const OPERATION_REQUESTS_PER_TOKEN = 100;

/** 実行した結果。秘密の値は入れない */
export type OperationOutcome =
  | { state: 'succeeded'; result: unknown }
  | { state: 'failed'; error: { code: string; message: string; data?: unknown } };

export interface OperationRequest {
  id: string;
  userId: string;
  /** 依頼したトークン */
  token: { id: string; name: string; revokedAt: Date | null };
  /** 操作の名前（契約の道を . でつないだもの） */
  operation: string;
  input: unknown;
  createdAt: Date;
  /** ここから先は実行できない */
  expiresAt: Date;
  /** 保存されている状態。いまの状態は operationRequestState で読む */
  saved: { state: 'pending' | 'running' | 'cancelled' } | OperationOutcome;
}

/** 本人がまだ実行していない依頼の、並べて見せる分。targetId は依頼の入力にある対象の ID（params.id か id。どちらの形かは操作による）で、なければ null */
export type WaitingOperationRequest = Pick<
  OperationRequest,
  'id' | 'operation' | 'token' | 'expiresAt'
> & { targetId: string | null };

/** expired は実行しないまま期限が切れたか、依頼したトークンが失効したもの。unknown は、実行したが結果が分からないもの */
export type OperationRequestState = OperationRequest['saved']['state'] | 'expired' | 'unknown';

/** 依頼のいまの状態 */
export function operationRequestState(
  { saved, token, expiresAt }: Pick<OperationRequest, 'saved' | 'token' | 'expiresAt'>,
  now: Date,
): OperationRequestState {
  if (saved.state === 'pending') {
    return token.revokedAt !== null || now >= expiresAt ? 'expired' : 'pending';
  }
  if (saved.state === 'running') {
    return now.getTime() >= expiresAt.getTime() + RUN_LIMIT_MS ? 'unknown' : 'running';
  }
  return saved.state;
}
