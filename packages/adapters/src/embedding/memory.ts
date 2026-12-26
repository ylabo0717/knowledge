import {
  type Embedder,
  EmbeddingConnectionError,
  type EmbeddingConnector,
  type EmbeddingServer,
  type SemanticIndex,
  type SemanticSearchSettingsDeps,
} from '@knowledge/core';
import { MemorySearchIndex } from '../search/memory.js';
import { MemorySemanticIndex } from '../search/semantic-memory.js';
import { MemoryUserRepository } from '../users/memory.js';

/** テスト用の、推論サーバーにつながない実装。どこにつないでも embedder で埋め込む */
export class MemoryEmbeddingConnector implements EmbeddingConnector {
  readonly checked: EmbeddingServer[] = [];
  /** 次からの確認を失敗させるわけ。null なら成功する */
  failure: ConstructorParameters<typeof EmbeddingConnectionError> | null = null;

  constructor(private readonly embedder: Embedder | null = null) {}

  connect(): Embedder {
    if (this.embedder === null) throw new Error('推論サーバーがない');
    return this.embedder;
  }

  async check(server: EmbeddingServer): Promise<void> {
    if (this.failure !== null) throw new EmbeddingConnectionError(...this.failure);
    this.checked.push(server);
  }

  async checkModel(server: EmbeddingServer): Promise<void> {
    // 届かないときなど、モデルを名乗らない失敗では、本物と同じく何もしない
    if (this.failure?.[0] === 'model_mismatch') throw new EmbeddingConnectionError(...this.failure);
    this.checked.push(server);
  }
}

/** テスト用の意味検索の口。minSimilarity を渡すと、環境変数で embedder の推論サーバーに決めたことにする */
export const memorySemanticSearch = ({
  index = new MemorySemanticIndex(new MemorySearchIndex(new MemoryUserRepository())),
  embedder = null,
  minSimilarity,
}: {
  index?: SemanticIndex;
  embedder?: Embedder | null;
  minSimilarity?: number;
} = {}) => ({
  semanticIndex: index,
  /** どこへでもつなぐ。送信先を限る場面では差し替える */
  outbound: { allows: () => true },
  embeddingServer: {
    env:
      embedder === null || minSimilarity === undefined
        ? null
        : {
            url: 'http://tei.example.com',
            model: embedder.model.name,
            revision: embedder.model.revision,
            minSimilarity,
          },
    connector: new MemoryEmbeddingConnector(embedder),
  } satisfies SemanticSearchSettingsDeps['embeddingServer'],
});
