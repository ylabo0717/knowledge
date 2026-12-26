import { describeSsoConnector } from './contract.js';
import { MemorySsoConnector } from './memory.js';

describeSsoConnector('memory', async (reachable) => {
  const unused = async () => {
    throw new Error('この共通テストではログインしない');
  };
  const connector = new MemorySsoConnector({ begin: unused, finish: unused });
  if (!reachable) connector.failure = ['unreachable', '届かない'];
  return {
    connector,
    connection: { issuer: 'https://idp.example.com', clientId: 'id', clientSecret: 's' },
  };
});
