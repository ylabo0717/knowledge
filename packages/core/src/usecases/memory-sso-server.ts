import type { SsoConnection } from '../domain/sso-server.js';
import type { SsoProvider } from '../ports/index.js';
import type { SsoSettingsDeps } from './current-sso.js';
import { memoryCipher } from './memory-cipher.js';

/** テスト用の、ID プロバイダーにつながない口。確かめた接続先は checked に足す */
export function memorySsoServer(env: SsoSettingsDeps['ssoServer']['env'] = null) {
  const checked: SsoConnection[] = [];
  return {
    env,
    checked,
    connector: {
      connect: (connection: SsoConnection) => ({ connection }) as unknown as SsoProvider,
      check: async (connection: SsoConnection) => {
        checked.push(connection);
      },
    },
    cipher: memoryCipher,
  };
}
