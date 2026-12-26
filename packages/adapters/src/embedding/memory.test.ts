import { FakeEmbedder } from '../testing/fake-embedder.js';
import { describeEmbeddingConnector, OTHER_MODEL } from './contract.js';
import { MemoryEmbeddingConnector } from './memory.js';

describeEmbeddingConnector('memory', async (state) => {
  const connector = new MemoryEmbeddingConnector(new FakeEmbedder());
  if (state === 'unreachable') connector.failure = ['unreachable', '届かない'];
  if (state === 'other_model') connector.failure = ['model_mismatch', '違う', OTHER_MODEL];
  return { connector, server: { url: 'http://tei.example.com', model: 'm', revision: 'r' } };
});
