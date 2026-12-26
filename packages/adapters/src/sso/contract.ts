import { type SsoConnection, SsoConnectionError, type SsoConnector } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの */
export interface SsoConnectorFixture {
  connector: SsoConnector;
  connection: SsoConnection;
}

/**
 * 設定ごとの ID プロバイダーへの口に共通のテスト。どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 * reachable が false なら、connection の ID プロバイダーに届かないようにしておく
 */
export function describeSsoConnector(
  name: string,
  create: (reachable: boolean) => Promise<SsoConnectorFixture>,
) {
  describe(`SsoConnector: ${name}`, () => {
    it('設定が使えれば、確認は何も投げない', async () => {
      const { connector, connection } = await create(true);
      await connector.check(connection);
    });

    it('届かなければ、確認は unreachable の SsoConnectionError を投げる', async () => {
      const { connector, connection } = await create(false);
      const error = await connector.check(connection).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SsoConnectionError);
      expect(error).toMatchObject({ reason: 'unreachable', actualIssuer: null });
    });

    it('ID プロバイダーを返すときはつながないので、届かなくても投げない', async () => {
      const { connector, connection } = await create(false);
      expect(connector.connect(connection)).toMatchObject({
        begin: expect.any(Function),
        finish: expect.any(Function),
      });
    });
  });
}
