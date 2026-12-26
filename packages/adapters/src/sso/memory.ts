import {
  type SsoConnection,
  SsoConnectionError,
  type SsoConnector,
  type SsoProvider,
  type SsoSettingsDeps,
} from '@knowledge/core';
import { AesSecretCipher } from '../cipher/aes.js';

/** テスト用の、ID プロバイダーにつながない実装。だれがログインしたことにするかは provider が決める */
export class MemorySsoConnector implements SsoConnector {
  readonly connected: SsoConnection[] = [];
  /** 次からつなげなかったことにするわけ。null ならつながる */
  failure: ConstructorParameters<typeof SsoConnectionError> | null = null;

  constructor(private readonly provider: SsoProvider | null = null) {}

  connect(connection: SsoConnection): SsoProvider {
    this.connected.push(connection);
    if (this.provider === null) throw new Error('ID プロバイダーがない');
    return this.provider;
  }

  async check(connection: SsoConnection): Promise<void> {
    if (this.failure !== null) throw new SsoConnectionError(...this.failure);
    this.connected.push(connection);
  }
}

/** テスト用の SSO の口。provider を渡すと、環境変数でその ID プロバイダーに決めたことにする */
export const memorySsoServer = (provider: SsoProvider | null = null, trustEmail = false) =>
  ({
    env:
      provider === null
        ? null
        : {
            connection: {
              issuer: 'https://idp.example.com',
              clientId: 'id',
              clientSecret: 'secret',
            },
            trustEmail,
          },
    connector: new MemorySsoConnector(provider),
    cipher: new AesSecretCipher(Buffer.alloc(32)),
  }) satisfies SsoSettingsDeps['ssoServer'];
