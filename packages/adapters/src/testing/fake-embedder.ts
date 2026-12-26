import type { Embedder, EmbeddingModel } from '@knowledge/core';

/**
 * 決定的な偽物の埋め込み。文字の 2-gram（pg_bigm と同じく 2 文字ずつ）を次元に振り分けて数え、L2 正規化する。
 * 2-gram の重なりが多い文字ほど近くなる。意味は分からないので、言い換えの近さは確かめられない（本物のモデルで後で確かめる）。
 * CI と、本物のアプリでの動作の確認に使う（本物のモデルの推論はできない環境でも動かせるように）
 */
export function fakeEmbedding(text: string, dimensions: number): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const chars = [...text.toLowerCase()];
  const grams =
    chars.length === 1 ? chars : chars.slice(1).map((char, i) => `${chars[i] ?? ''}${char}`);
  for (const gram of grams) {
    const bucket = fnv1a(gram) % dimensions;
    vector[bucket] = (vector[bucket] ?? 0) + 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  // 空の文字は、どの文字とも同じ近さにしないよう、決まった向きにする
  if (norm === 0) return vector.map((_, i) => (i === 0 ? 1 : 0));
  return vector.map((x) => x / norm);
}

/** 32 ビットの FNV-1a */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** fakeEmbedding で埋め込む偽物の Embedder */
export class FakeEmbedder implements Embedder {
  readonly model: EmbeddingModel;

  constructor(dimensions = 512) {
    this.model = { name: 'fake-bigram', revision: '1', dimensions };
  }

  async embed(inputs: string[]): Promise<number[][]> {
    return inputs.map((input) => fakeEmbedding(input, this.model.dimensions));
  }
}
