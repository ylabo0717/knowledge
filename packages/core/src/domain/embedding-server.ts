/**
 * 意味検索の設定。
 */

/** 埋め込みを作る推論サーバー */
export interface EmbeddingServer {
  /** 推論サーバーの起点の URL。空なら意味検索を使わない */
  url: string;
  /** 推論サーバーが読み込んだモデルの名前 */
  model: string;
  /** 読み込んだモデルの版（Hugging Face のコミットなど）。モデルが黙って変わって、違う埋め込みが混ざるのを防ぐ */
  revision: string;
}

/** 管理画面で決める意味検索の設定 */
export interface SemanticSearchSettings extends EmbeddingServer {
  /** 検索に使う節の、検索語とのコサイン類似度の下限（SemanticSearchDeps の minSimilarity） */
  minSimilarity: number;
}

/**
 * 推論サーバーを使えなかったわけ。
 * - unreachable: サーバーが見つからないか、応答がない
 * - not_embedding: 応答はあったが、埋め込みを作れない
 * - dimensions: 埋め込みの次元が、索引の次元と違う
 * - model_mismatch: 読み込んでいるモデルかリビジョンが、設定と違う
 * - host_not_allowed: 運用者が送信を許していないホスト（OutboundPolicy）なので、つながなかった
 */
export type EmbeddingFailureReason =
  'unreachable' | 'not_embedding' | 'dimensions' | 'model_mismatch' | 'host_not_allowed';

/** 推論サーバーを使えなかった。元のエラーは cause */
export class EmbeddingConnectionError extends Error {
  constructor(
    readonly reason: EmbeddingFailureReason,
    message: string,
    /** 推論サーバーが読み込んでいるモデル。model_mismatch のときだけ */
    readonly actual: { model: string; revision: string | null } | null = null,
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}
