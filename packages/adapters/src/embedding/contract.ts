import type { Embedder } from '@knowledge/core';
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
