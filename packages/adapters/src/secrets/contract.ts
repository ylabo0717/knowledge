import type { SecretScanner } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

// コミット前の gitleaks が、このテストの値を本物の秘密情報として止めないよう、文字列をつないで作る
const awsKey = ['AKIA', 'Z3MHXQ2RTY7KUBWD'].join('');

/** 秘密情報を探す口に共通のテスト。どの実装も、このテストを通ること。create はテストごとに呼ぶ */
export function describeSecretScanner(name: string, create: () => SecretScanner) {
  describe(`SecretScanner: ${name}`, () => {
    // 覚えた結果を返す実装もあるので、同じ本文を 2 回調べる
    it('ふつうの文章からは、何度調べても何も見つけない', async () => {
      const scanner = create();
      for (let i = 0; i < 2; i++) {
        expect(await scanner.scan('API の鍵はノートには書かない。', 'u1')).toEqual({
          findings: [],
          complete: true,
        });
      }
    });

    it('見つけた秘密情報は、何度調べても、行と伏せた抜粋で返す', async () => {
      const scanner = create();
      for (let i = 0; i < 2; i++) {
        expect(await scanner.scan(`設定のメモ\naws の鍵: ${awsKey}`, 'u1')).toEqual({
          findings: [
            {
              ruleId: 'aws-access-token',
              description: expect.any(String),
              line: 2,
              excerpt: 'aws の鍵: AKIA****',
            },
          ],
          complete: true,
        });
      }
    });
  });
}
