import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { cachedEmbedder } from './cache.mts';

const model = { name: 'test', revision: 'a', dimensions: 2 };
const timeout = Object.assign(new Error(), { code: 'TIMEOUT' });
it('再開時に同じ入力を再利用し、未処理の入力だけを送り、元の順に戻す', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vectors-'));
  try {
    const path = join(dir, 'test.sqlite');
    const embed = vi.fn(async (inputs: string[]) =>
      inputs.map((s) => (s === 'a' ? [1, 0] : [0, 1])),
    );
    const first = cachedEmbedder({ model, embed }, path);
    await first.embed(['a']);
    first.close();
    const next = cachedEmbedder({ model, embed }, path);
    expect(await next.embed(['b', 'a', 'b'])).toEqual([
      [0, 1],
      [1, 0],
      [0, 1],
    ]);
    expect(embed.mock.calls).toEqual([[['a']], [['b']]]);
    next.close();
    const changed = cachedEmbedder({ model: { ...model, revision: 'b' }, embed }, path);
    await changed.embed(['a']);
    expect(embed).toHaveBeenCalledTimes(3);
    changed.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it('時間切れは2回まで再試行し、失敗を保存しない', async () => {
  const embed = vi.fn().mockRejectedValue(timeout);
  const cache = cachedEmbedder({ model, embed }, ':memory:');
  await expect(cache.embed(['a'])).rejects.toBe(timeout);
  expect(embed).toHaveBeenCalledTimes(3);
  embed.mockRejectedValueOnce(new Error('invalid'));
  await expect(cache.embed(['a'])).rejects.toThrow('invalid');
  expect(embed).toHaveBeenCalledTimes(4);
  embed.mockRejectedValueOnce(timeout).mockResolvedValueOnce([[1, 0]]);
  expect(await cache.embed(['a'])).toEqual([[1, 0]]);
  cache.close();
});

it('入力の数と合わない応答を保存せず、空の入力は推論しない', async () => {
  const embed = vi
    .fn()
    .mockResolvedValueOnce([[1, 0]])
    .mockResolvedValueOnce([
      [1, 0],
      [0, 1],
    ]);
  const cache = cachedEmbedder({ model, embed }, ':memory:');
  try {
    expect(await cache.embed([])).toEqual([]);
    await expect(cache.embed(['a', 'b'])).rejects.toThrow('数');
    expect(await cache.embed(['a', 'b'])).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(embed.mock.calls).toEqual([[['a', 'b']], [['a', 'b']]]);
  } finally {
    cache.close();
  }
});

it('推論失敗直後の疎通確認は、前に成功した入力でもサーバーに送る', async () => {
  const embed = vi
    .fn()
    .mockResolvedValueOnce([[1, 0]])
    .mockRejectedValue(new Error('offline'));
  const cache = cachedEmbedder({ model, embed }, ':memory:');
  try {
    await cache.embed(['probe']);
    await expect(cache.embed(['note'])).rejects.toThrow('offline');
    await expect(cache.embed(['probe'])).rejects.toThrow('offline');
  } finally {
    cache.close();
  }
});
