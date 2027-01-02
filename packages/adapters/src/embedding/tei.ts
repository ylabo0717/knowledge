import {
  type Embedder,
  EmbeddingConnectionError,
  type EmbeddingConnector,
  type EmbeddingModel,
  type EmbeddingServer,
  type SemanticSearchSettings,
} from '@knowledge/core';
import { type Env, httpUrlFromEnv } from '../env.js';
import { realTimers, type Timers } from '../timers.js';

export interface TeiEmbedderConfig {
  /** 自分で動かす TEI（text-embeddings-inference）の起点の URL（例 http://tei:8080）。POST /embed を呼ぶ */
  url: string;
  /** TEI が読み込んだモデル。TEI の --model-id と --revision と同じものを書く（世代の記録に使う） */
  model: EmbeddingModel;
  /** 1 回の要求の待ち時間の上限（ミリ秒）。省けば TEI_TIMEOUT_MS */
  timeoutMs?: number;
}

/**
 * 環境変数で決めた意味検索の設定（EMBEDDING_URL・EMBEDDING_MODEL・EMBEDDING_MODEL_REVISION・EMBEDDING_MIN_SIMILARITY）。
 * EMBEDDING_URL がなければ null で、管理画面で決める。リビジョンを決めずに main を読むと、モデルが黙って変わっても世代が変わらず、
 * 違うモデルの埋め込みが混ざる。類似度の分かれ方もモデルで違う。だから、どれも既定を置かずに必ず書かせる
 */
export function semanticSearchFromEnv(env: Env): SemanticSearchSettings | null {
  if (!env.EMBEDDING_URL) return null;
  const url = httpUrlFromEnv(env, 'EMBEDDING_URL');
  const model = env.EMBEDDING_MODEL;
  const revision = env.EMBEDDING_MODEL_REVISION;
  if (!model || !revision) {
    throw new Error(
      'EMBEDDING_URL を設定したら、EMBEDDING_MODEL と EMBEDDING_MODEL_REVISION も設定する（TEI の --model-id と --revision と同じもの）',
    );
  }
  const value = env.EMBEDDING_MIN_SIMILARITY?.trim() ?? '';
  const minSimilarity = Number(value);
  if (value === '' || !(minSimilarity >= -1 && minSimilarity <= 1)) {
    throw new Error(
      `EMBEDDING_URL を設定したら、EMBEDDING_MIN_SIMILARITY を -1 から 1 の数で設定する（いまは ${value || '空'}。値は deploy/README.md の「意味検索」）`,
    );
  }
  return { url, model, revision, minSimilarity };
}

const endpointOf = (url: string, path: string) => `${url.replace(/\/+$/, '')}/${path}`;

/** 推論サーバーの失敗。code は失敗の記録（failureReason）に残す分類 */
class EmbeddingError extends Error {
  override readonly name = 'EmbeddingError';

  constructor(
    readonly code: `HTTP_${number}` | 'INVALID_RESPONSE' | 'WRONG_DIMENSIONS' | 'TIMEOUT',
    message: string,
  ) {
    super(message);
  }
}

/** 推論サーバーへの 1 回の要求に、待ち時間の上限（ミリ秒）を付ける。過ぎたら要求をやめて TIMEOUT にする */
async function withDeadline<T>(
  timers: Timers,
  timeoutMs: number,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = timers.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await request(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    throw new EmbeddingError('TIMEOUT', `推論サーバーが ${timeoutMs} ミリ秒以内に応答しなかった`);
  } finally {
    timers.clearTimeout(timer);
  }
}

/** 1 回の要求に入れる入力の数。TEI の --max-client-batch-size の既定（32） */
const TEI_BATCH = 32;

/** 1 回の要求の待ち時間の上限（ミリ秒）の既定。ジョブ処理が節をまとめて埋め込むときの上限 */
export const TEI_TIMEOUT_MS = 30_000;

/**
 * TEI の POST /embed で埋め込みを作る。正規化（normalize）と、モデルの上限より長い入力の切り詰め（truncate）を TEI に頼む。
 * プーリング（ruri-v3 は平均）はモデルの設定を TEI が読む。入力は TEI_BATCH 件ずつ順に送り、1 回ごとに待ち時間の上限（timeoutMs）を設ける。
 * 失敗の文には入力も応答の本文も入れない（ノートの本文をログに残さない）
 */
export class TeiEmbedder implements Embedder {
  readonly model: EmbeddingModel;
  private readonly endpoint: string;
  private readonly timeoutMs: number;

  constructor(
    config: TeiEmbedderConfig,
    private readonly timers: Timers = realTimers,
  ) {
    this.model = { ...config.model };
    this.endpoint = endpointOf(config.url, 'embed');
    this.timeoutMs = config.timeoutMs ?? TEI_TIMEOUT_MS;
  }

  async embed(inputs: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let i = 0; i < inputs.length; i += TEI_BATCH) {
      vectors.push(...(await this.request(inputs.slice(i, i + TEI_BATCH))));
    }
    return vectors;
  }

  private async request(inputs: string[]): Promise<number[][]> {
    const body = await withDeadline(this.timers, this.timeoutMs, async (signal) => {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ inputs, normalize: true, truncate: true }),
        signal,
        // 転送された先には送らない（許したホストから、許していないホストへノートの文が渡る）。3xx の失敗になる
        redirect: 'manual',
      });
      if (!response.ok) {
        throw new EmbeddingError(
          `HTTP_${response.status}`,
          `埋め込みの推論サーバーが ${response.status} を返した`,
        );
      }
      return response.json().catch(() => {
        throw new EmbeddingError('INVALID_RESPONSE', '埋め込みの推論サーバーの応答が JSON でない');
      });
    });
    return this.parse(body, inputs.length);
  }

  /** 応答が、入力の数だけの、モデルの次元の数の配列か確かめる */
  private parse(body: unknown, count: number): number[][] {
    const { dimensions } = this.model;
    if (!Array.isArray(body) || body.length !== count) {
      throw new EmbeddingError(
        'INVALID_RESPONSE',
        `埋め込みの応答の数が入力の数（${count}）と合わない`,
      );
    }
    for (const vector of body) {
      if (
        !Array.isArray(vector) ||
        !vector.every((x) => typeof x === 'number' && Number.isFinite(x))
      ) {
        throw new EmbeddingError('INVALID_RESPONSE', '埋め込みの応答が数の並びでない');
      }
      if (vector.length !== dimensions) {
        throw new EmbeddingError(
          'WRONG_DIMENSIONS',
          `埋め込みの応答が ${dimensions} 次元でない（${vector.length} 次元）`,
        );
      }
    }
    return body as number[][];
  }
}

/** 接続の確認で、1 回の要求の待ち時間の上限（ミリ秒）。画面で待っているので短くする */
export const TEI_CHECK_TIMEOUT_MS = 10_000;

/** TEI につなぐ口。dimensions は DB の列（vector の次元）に合わせ、違う次元を返すモデルの応答を失敗にする */
export class TeiConnector implements EmbeddingConnector {
  /** timeoutMs は connect で返す口の、1 回の要求の待ち時間の上限 */
  constructor(
    private readonly dimensions: number,
    private readonly timeoutMs: number = TEI_TIMEOUT_MS,
    private readonly timers: Timers = realTimers,
  ) {}

  connect(server: EmbeddingServer): Embedder {
    return this.embedder(server, this.timeoutMs);
  }

  async check(server: EmbeddingServer): Promise<void> {
    const loaded = this.loadedModel(server.url);
    try {
      await this.embedder(server, TEI_CHECK_TIMEOUT_MS).embed(['確認']);
    } catch (error) {
      throw connectionError(error);
    }
    assertModel(await loaded, server);
  }

  async checkModel(server: EmbeddingServer): Promise<void> {
    assertModel(await this.loadedModel(server.url), server);
  }

  private embedder({ url, model, revision }: EmbeddingServer, timeoutMs: number): TeiEmbedder {
    return new TeiEmbedder(
      { url, model: { name: model, revision, dimensions: this.dimensions }, timeoutMs },
      this.timers,
    );
  }

  /** TEI の GET /info が名乗るモデル。転送されたら redirected（転送先を見ていないので、名乗らない TEI と同じ扱いにしない）。revision は --revision を付けて起動していなければ null。読めなければ null（確かめない） */
  private async loadedModel(url: string): Promise<LoadedModel> {
    try {
      const info = await withDeadline(this.timers, TEI_CHECK_TIMEOUT_MS, async (signal) => {
        const response = await fetch(endpointOf(url, 'info'), { signal, redirect: 'manual' });
        if (response.status >= 300 && response.status < 400) return 'redirected';
        return (await response.json()) as { model_id?: unknown; model_sha?: unknown } | null;
      });
      if (info === 'redirected') return info;
      if (typeof info?.model_id !== 'string') return null;
      const revision = typeof info.model_sha === 'string' ? info.model_sha : null;
      return { model: info.model_id, revision };
    } catch {
      return null;
    }
  }
}

type LoadedModel = EmbeddingConnectionError['actual'] | 'redirected';

/** 推論サーバーの名乗ったモデルが、設定と違うか、転送されて分からなければ投げる。名乗らなければ確かめない */
function assertModel(actual: LoadedModel, server: EmbeddingServer): void {
  if (actual === 'redirected') {
    throw new EmbeddingConnectionError('not_embedding', '推論サーバーの GET /info が転送された');
  }
  if (actual === null || sameModel(actual, server)) return;
  throw new EmbeddingConnectionError(
    'model_mismatch',
    '推論サーバーが読み込んでいるモデルが設定と違う',
    actual,
  );
}

/** 取得済みのモデルのディレクトリ（--model-id /model）で起動した TEI は、モデルの名前を名乗らないので、名前を比べない */
const sameModel = (
  actual: NonNullable<EmbeddingConnectionError['actual']>,
  { model, revision }: EmbeddingServer,
) =>
  (actual.model.startsWith('/') || actual.model === model) &&
  (actual.revision === null || actual.revision === revision);

function connectionError(error: unknown): EmbeddingConnectionError {
  const reason =
    !(error instanceof EmbeddingError) || error.code === 'TIMEOUT'
      ? 'unreachable'
      : error.code === 'WRONG_DIMENSIONS'
        ? 'dimensions'
        : 'not_embedding';
  return new EmbeddingConnectionError(reason, '推論サーバーを使えなかった', null, error);
}
