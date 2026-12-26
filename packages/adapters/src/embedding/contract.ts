import {
  type Embedder,
  EmbeddingConnectionError,
  type EmbeddingConnector,
  type EmbeddingServer,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** ベクトルの長さ（L2 ノルム） */
const normOf = (vector: number[]) => Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));

/** 2 つのベクトルが、浮動小数の誤差の範囲で同じか */
const same = (a: number[] | undefined, b: number[] | undefined) =>
  a !== undefined &&
  b !== undefined &&
  a.length === b.length &&
  a.every((x, i) => Math.abs(x - (b[i] ?? Number.NaN)) < 1e-6);

/**
 * 埋め込みを作る接続口に共通のテスト。どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 * 意味の近さはモデルによるので確かめず、数・順・次元・正規化・決定性を確かめる
 */
export function describeEmbedder(name: string, create: () => Promise<Embedder>) {
  describe(`Embedder: ${name}`, () => {
    it('入力ごとに、モデルの次元の L2 正規化したベクトルを返す', async () => {
      const embedder = await create();
      const vectors = await embedder.embed(['検索文書: 先頭ゼロが消える', '検索文書: 文字化け']);
      expect(vectors).toHaveLength(2);
      for (const vector of vectors) {
        expect(vector).toHaveLength(embedder.model.dimensions);
        expect(normOf(vector)).toBeCloseTo(1, 5);
      }
    });

    it('入力の順に返す。入れ替えると、返すベクトルも同じく入れ替わる', async () => {
      const embedder = await create();
      const [a, b] = await embedder.embed(['先頭ゼロ', '文字化け']);
      const [b2, a2] = await embedder.embed(['文字化け', '先頭ゼロ']);
      expect(same(a, a2)).toBe(true);
      expect(same(b, b2)).toBe(true);
      expect(same(a, b)).toBe(false);
    });

    it('一度に多くの入力を渡しても、すべてを入力の順に返す', async () => {
      const embedder = await create();
      const inputs = Array.from({ length: 70 }, (_, i) => `節 ${i} の本文`);
      const vectors = await embedder.embed(inputs);
      expect(vectors).toHaveLength(70);
      const [last] = await embedder.embed([inputs[69] ?? '']);
      expect(same(vectors[69], last)).toBe(true);
    });

    it('入力が空なら空を返す', async () => {
      const embedder = await create();
      expect(await embedder.embed([])).toEqual([]);
    });
  });
}

/** 共通テストに渡すもの */
export interface EmbeddingConnectorFixture {
  connector: EmbeddingConnector;
  server: EmbeddingServer;
}

/** other_model のサーバーが読み込んでいる、設定と違うモデル */
export const OTHER_MODEL = { model: 'other-model', revision: 'rev-9' };

/** 確認に失敗したわけ。成功すれば null */
export const failureOf = (checked: Promise<void>) =>
  checked.then(
    () => null,
    (error: unknown) => {
      if (!(error instanceof EmbeddingConnectionError)) throw error;
      return { reason: error.reason, actual: error.actual };
    },
  );

/**
 * 推論サーバーにつなぐ口に共通のテスト。どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 * state は server の推論サーバーのようす。other_model なら、設定と違う OTHER_MODEL を読み込んでいる
 */
export function describeEmbeddingConnector(
  name: string,
  create: (state: 'ready' | 'unreachable' | 'other_model') => Promise<EmbeddingConnectorFixture>,
) {
  describe(`EmbeddingConnector: ${name}`, () => {
    it('使えるサーバーなら、どちらの確認も成功し、返した口で埋め込める', async () => {
      const { connector, server } = await create('ready');
      await connector.check(server);
      await connector.checkModel(server);
      expect(await connector.connect(server).embed(['本文'])).toHaveLength(1);
    });

    it('届かなければ、確認は unreachable で失敗する。モデルだけの確認と、口を返すだけでは失敗しない', async () => {
      const { connector, server } = await create('unreachable');
      expect(await failureOf(connector.check(server))).toEqual({
        reason: 'unreachable',
        actual: null,
      });
      await connector.checkModel(server);
      connector.connect(server);
    });

    it('読み込んでいるモデルが設定と違えば、どちらの確認も実際のモデルを添えて失敗する', async () => {
      const { connector, server } = await create('other_model');
      const expected = { reason: 'model_mismatch', actual: OTHER_MODEL };
      expect(await failureOf(connector.check(server))).toEqual(expected);
      expect(await failureOf(connector.checkModel(server))).toEqual(expected);
    });
  });
}
