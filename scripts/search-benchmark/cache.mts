import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Embedder } from '../../packages/core/src/ports/index.ts';

async function infer(source: Embedder, texts: string[]) {
  // モデルや応答の不備は待っても直らない。時間切れだけ、最初の要求を含めて最大 3 回試す。
  for (let attempt = 1; ; attempt++) {
    try {
      return await source.embed(texts);
    } catch (error) {
      if (attempt >= 3 || !(error instanceof Error && 'code' in error && error.code === 'TIMEOUT'))
        throw error;
      console.error(`推論が時間切れになりました。再試行 ${attempt}/2`);
    }
  }
}

// 文書と質問のどちらも、接頭辞や分割方法が変わると入力が変わる。ID ではなく推論直前の文字列で照合する。
export function cachedEmbedder(source: Embedder, path: string) {
  const { model } = source;
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS vectors (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const read = db.prepare('SELECT value FROM vectors WHERE key=?');
  const write = db.prepare('INSERT OR IGNORE INTO vectors VALUES (?,?)');
  let needsProbe = false;
  return {
    model,
    close: () => db.close(),
    async embed(inputs: string[]) {
      if (!inputs.length) return [];
      // embedPendingNotes は失敗直後に同じ口で疎通を調べる。確認用の文が保存済みでも、停止を見逃さないよう実際に送る。
      const bypass = needsProbe;
      needsProbe = true;
      const keys: string[] = [];
      const keyFor = (text: string) =>
        createHash('sha256')
          .update(JSON.stringify([model.name, model.revision, model.dimensions, text]))
          .digest('hex');
      const vectors = new Map<string, number[]>();
      const missing = new Map<string, string>();
      for (const text of inputs) {
        const key = keyFor(text);
        keys.push(key);
        const row = bypass ? undefined : read.get(key);
        if (!row) {
          missing.set(key, text);
          continue;
        }
        const vector: unknown = JSON.parse(String(row.value));
        if (
          !Array.isArray(vector) ||
          vector.length !== model.dimensions ||
          !vector.every(Number.isFinite)
        )
          throw new Error('保存したベクトルが不正です');
        vectors.set(key, vector);
      }
      if (missing.size) {
        const result = await infer(source, [...missing.values()]);
        if (result.length !== missing.size) throw new Error('埋め込みの数が入力と合いません');
        for (const [i, key] of [...missing.keys()].entries()) {
          const vector = result[i];
          if (!vector) throw new Error('埋め込みがありません');
          if (!bypass) write.run(key, JSON.stringify(vector));
          vectors.set(key, vector);
        }
      }
      const ordered = keys.map((key) => {
        const vector = vectors.get(key);
        if (!vector) throw new Error('埋め込みがありません');
        return vector;
      });
      needsProbe = false;
      return ordered;
    },
  };
}
