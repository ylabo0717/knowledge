import type { SecretScan } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { CachedSecretScanner } from './cached.js';

const clean: SecretScan = { findings: [], complete: true };
const incomplete: SecretScan = { findings: [], complete: false };
const found: SecretScan = {
  findings: [{ ruleId: 'test', description: 'テスト用', line: 1, excerpt: 'SECR****' }],
  complete: true,
};

/** 調べた本文を覚え、results にある本文にはその結果を順に（最後のものは何度でも）、ほかの本文には clean を返す検査器 */
function setup(results: Record<string, (SecretScan | Error)[]> = {}, maxEntries?: number) {
  const scanned: string[] = [];
  const scanner = new CachedSecretScanner(
    {
      scan: async (text) => {
        scanned.push(text);
        const queue = results[text] ?? [clean];
        const result = queue.length > 1 ? queue.shift() : queue[0];
        if (result instanceof Error) throw result;
        return result ?? clean;
      },
    },
    maxEntries,
  );
  return { scanner, scanned };
}

describe('CachedSecretScanner', () => {
  it('最後まで調べて何も見つからなかった本文は、次から調べ直さずに同じ結果を返す', async () => {
    const { scanner, scanned } = setup();
    for (let i = 0; i < 3; i++) expect(await scanner.scan('ふつうの文章', 'u1')).toEqual(clean);
    expect(scanned).toEqual(['ふつうの文章']);
  });

  it('本文が少しでも違えば調べる', async () => {
    const { scanner, scanned } = setup({ '設定 SECRET': [found] });
    expect(await scanner.scan('設定', 'u1')).toEqual(clean);
    expect(await scanner.scan('設定 SECRET', 'u1')).toEqual(found);
    expect(await scanner.scan('設定 ', 'u1')).toEqual(clean);
    expect(scanned).toEqual(['設定', '設定 SECRET', '設定 ']);
  });

  it('見つかった本文は覚えず、毎回調べて見つけた箇所を返す', async () => {
    const { scanner, scanned } = setup({ SECRET: [found] });
    for (let i = 0; i < 2; i++) expect(await scanner.scan('SECRET', 'u1')).toEqual(found);
    expect(scanned).toEqual(['SECRET', 'SECRET']);
  });

  it('調べきれなかったことと失敗は覚えず、次は調べ直した結果を返す', async () => {
    const { scanner, scanned } = setup({
      長い文章: [incomplete, new Error('検査のスレッドが落ちた'), found],
    });
    expect(await scanner.scan('長い文章', 'u1')).toEqual(incomplete);
    await expect(scanner.scan('長い文章', 'u1')).rejects.toThrow('検査のスレッドが落ちた');
    expect(await scanner.scan('長い文章', 'u1')).toEqual(found);
    expect(scanned).toHaveLength(3);
  });

  it('覚える数の上限を超えたら、いちばん長く使っていない本文から忘れる', async () => {
    const { scanner, scanned } = setup({}, 2);
    for (const text of ['A', 'B', 'A', 'C']) await scanner.scan(text, 'u1');
    expect(scanned).toEqual(['A', 'B', 'C']);
    // B を忘れ、使ったばかりの A は覚えている
    await scanner.scan('A', 'u1');
    expect(scanned).toEqual(['A', 'B', 'C']);
    await scanner.scan('B', 'u1');
    expect(scanned).toEqual(['A', 'B', 'C', 'B']);
  });
});
