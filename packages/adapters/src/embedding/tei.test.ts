import { failureReason } from '@knowledge/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeTei } from '../testing/fake-tei.js';
import { ManualTimers } from '../testing/manual-timers.js';
import {
  describeEmbedder,
  describeEmbeddingConnector,
  failureOf,
  OTHER_MODEL,
} from './contract.js';
import {
  semanticSearchFromEnv,
  TEI_CHECK_TIMEOUT_MS,
  TEI_TIMEOUT_MS,
  TeiConnector,
  TeiEmbedder,
} from './tei.js';

/** テストの中で立てた偽物の TEI に対して、TEI の実装を確かめる */
let tei: FakeTei;
/** 偽物の TEI の既定の返し方（fakeEmbedding で埋め込む） */
let embedReply: FakeTei['reply'];
const model = { name: 'cl-nagoya/ruri-v3-130m', revision: 'rev-1', dimensions: 512 };

beforeAll(async () => {
  tei = await FakeTei.start();
  embedReply = tei.reply;
});

afterAll(async () => {
  await tei?.close();
});

/** もう待ち受けていない推論サーバーの URL */
async function closedUrl(): Promise<string> {
  const closed = await FakeTei.start();
  const { url } = closed;
  await closed.close();
  return url;
}

describeEmbedder('tei', async () => new TeiEmbedder({ url: tei.url, model }));

describe('TeiEmbedder', () => {
  beforeEach(() => {
    tei.reply = embedReply;
    tei.requests.length = 0;
  });

  it('渡した文字をそのまま、正規化と切り詰めを指定して /embed に送る', async () => {
    await new TeiEmbedder({ url: `${tei.url}/`, model }).embed(['検索文書: 題\n本文']);
    expect(tei.requests).toEqual([
      { inputs: ['検索文書: 題\n本文'], normalize: true, truncate: true },
    ]);
  });

  it('一度に送れる数（32）ごとに分けて送る', async () => {
    const inputs = Array.from({ length: 70 }, (_, i) => `${i}`);
    await new TeiEmbedder({ url: tei.url, model }).embed(inputs);
    expect(tei.requests.map((r) => r.inputs.length)).toEqual([32, 32, 6]);
  });

  it('失敗の応答・次元の違う応答・数の合わない応答・形の違う応答は失敗にし、文に入力を入れない', async () => {
    const embedder = new TeiEmbedder({ url: tei.url, model });
    const input = '社外秘の手順';
    const replies = [
      { status: 500, body: { error: '社外秘の手順', error_type: 'Backend' } },
      { status: 200, body: [new Array(768).fill(0)] },
      { status: 200, body: [new Array(512).fill(0), new Array(512).fill(0)] },
      { status: 200, body: { embeddings: [] } },
      { status: 200, body: [new Array(512).fill('0')] },
    ];
    for (const reply of replies) {
      tei.reply = () => reply;
      const error = await embedder.embed([input]).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(Error);
      expect(String((error as Error).message)).not.toContain(input);
    }
  });

  it('失敗の分類（failureReason）で、応答の状態コード・形の違う応答・時間切れ・届かないことを見分けられる', async () => {
    const reasonOf = (embedder: TeiEmbedder) =>
      embedder.embed(['本文']).then(() => null, failureReason);
    const embedder = new TeiEmbedder({ url: tei.url, model });
    tei.reply = () => ({ status: 413, body: { error: '長すぎる' } });
    expect(await reasonOf(embedder)).toBe('EmbeddingError HTTP_413');
    tei.reply = () => ({ status: 200, body: { embeddings: [] } });
    expect(await reasonOf(embedder)).toBe('EmbeddingError INVALID_RESPONSE');

    tei.reply = () => 'hang';
    const timers = new ManualTimers();
    const timedOut = reasonOf(new TeiEmbedder({ url: tei.url, model }, timers));
    await timers.armed();
    timers.advance(TEI_TIMEOUT_MS);
    expect(await timedOut).toBe('EmbeddingError TIMEOUT');

    const unreachable = new TeiEmbedder({ url: await closedUrl(), model });
    expect(await reasonOf(unreachable)).toBe('TypeError ECONNREFUSED');
  });

  it('転送されても、転送先へは送らずに失敗にする', async () => {
    const elsewhere = await FakeTei.start();
    tei.reply = () => ({ status: 307, body: {}, location: `${elsewhere.url}/embed` });
    const failure = await new TeiEmbedder({ url: tei.url, model })
      .embed(['本文'])
      .then(() => null, failureReason);
    await elsewhere.close();
    expect(failure).toBe('EmbeddingError HTTP_307');
    expect(elsewhere.requests).toEqual([]);
  });

  it('GET /info が転送されたら、モデルを確かめられないので失敗にする', async () => {
    tei.infoLocation = `${tei.url}/elsewhere`;
    const server = { url: tei.url, model: model.name, revision: model.revision };
    const connector = new TeiConnector(512);
    const failures = await Promise.allSettled([
      connector.check(server),
      connector.checkModel(server),
    ]);
    tei.infoLocation = null;
    expect(failures).toMatchObject([
      { reason: { reason: 'not_embedding' } },
      { reason: { reason: 'not_embedding' } },
    ]);
  });

  it('待ち時間の上限までに応答がなければ、要求をやめて失敗にする', async () => {
    tei.reply = () => 'hang';
    const timers = new ManualTimers();
    let settled = false;
    const result = new TeiEmbedder({ url: tei.url, model }, timers).embed(['本文']).finally(() => {
      settled = true;
    });
    await timers.armed();
    timers.advance(TEI_TIMEOUT_MS - 1);
    // 応答のない要求は、上限の手前では待ち続ける（次の処理の番まで回しても終わらない）
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    timers.advance(1);
    await expect(result).rejects.toThrow(`${TEI_TIMEOUT_MS} ミリ秒`);
  });

  it('待ち時間の上限を設定で短くできる（検索語の埋め込みは検索を待たせないよう短くする）', async () => {
    tei.reply = () => 'hang';
    const timers = new ManualTimers();
    let settled = false;
    const result = new TeiEmbedder({ url: tei.url, model, timeoutMs: 1_000 }, timers)
      .embed(['検索クエリ: 本文'])
      .finally(() => {
        settled = true;
      });
    await timers.armed();
    timers.advance(999);
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    timers.advance(1);
    await expect(result).rejects.toThrow('1000 ミリ秒');
  });

  it('推論サーバーに届かなければ失敗にする', async () => {
    await expect(
      new TeiEmbedder({ url: await closedUrl(), model }).embed(['本文']),
    ).rejects.toThrow();
  });
});

describeEmbeddingConnector('tei', async (state) => {
  tei.reply = embedReply;
  tei.info =
    state === 'other_model'
      ? { model_id: OTHER_MODEL.model, model_sha: OTHER_MODEL.revision }
      : { model_id: model.name, model_sha: model.revision };
  return {
    connector: new TeiConnector(512, TEI_TIMEOUT_MS, new ManualTimers()),
    server: {
      url: state === 'unreachable' ? await closedUrl() : tei.url,
      model: model.name,
      revision: model.revision,
    },
  };
});

describe('TeiConnector', () => {
  const server = { url: '', model: model.name, revision: model.revision };
  const check = (changes = {}, timers = new ManualTimers()) =>
    new TeiConnector(512, 1_000, timers).check({ ...server, url: tei.url, ...changes });
  beforeEach(() => {
    tei.reply = embedReply;
    tei.info = null;
  });

  it('設定のモデルと DB の次元で埋め込む口を返す', async () => {
    const embedder = new TeiConnector(512).connect({ ...server, url: tei.url });
    expect(embedder.model).toEqual(model);
    expect(await embedder.embed(['本文'])).toHaveLength(1);
  });

  it('確認は、短い文を埋め込めれば成功する。モデルを名乗らないサーバーと、ディレクトリのモデルを読んだサーバーでは、モデルを比べない', async () => {
    await check();
    tei.info = { model_id: model.name, model_sha: model.revision };
    await check();
    tei.info = { model_id: '/model', model_sha: null };
    await check();
  });

  it('読み込んでいるモデルかリビジョンが設定と違えば、実際のモデルを添えて失敗にする', async () => {
    tei.info = { model_id: model.name, model_sha: 'rev-2' };
    expect(await failureOf(check())).toEqual({
      reason: 'model_mismatch',
      actual: { model: model.name, revision: 'rev-2' },
    });
    tei.info = { model_id: 'other', model_sha: null };
    expect(await failureOf(check())).toEqual({
      reason: 'model_mismatch',
      actual: { model: 'other', revision: null },
    });
  });

  it('モデルだけの確認は埋め込まず、名乗ったモデルが違うときだけ失敗にする', async () => {
    tei.reply = () => ({ status: 500, body: {} });
    const checkModel = () => new TeiConnector(512).checkModel({ ...server, url: tei.url });
    await checkModel();
    tei.info = { model_id: 'other', model_sha: null };
    expect(await failureOf(checkModel())).toMatchObject({ reason: 'model_mismatch' });
  });

  it('次元の違うモデル・埋め込めないサーバー・返事のないサーバーを見分ける', async () => {
    tei.reply = () => ({ status: 200, body: [new Array(768).fill(0)] });
    expect(await failureOf(check())).toMatchObject({ reason: 'dimensions' });
    for (const reply of [
      { status: 404, body: {} },
      { status: 200, body: {} },
    ]) {
      tei.reply = () => reply;
      expect(await failureOf(check())).toMatchObject({ reason: 'not_embedding' });
    }

    tei.reply = () => 'hang';
    const timers = new ManualTimers();
    const timedOut = failureOf(check({}, timers));
    await timers.armed();
    timers.advance(TEI_CHECK_TIMEOUT_MS);
    expect(await timedOut).toMatchObject({ reason: 'unreachable' });
  });
});

describe('semanticSearchFromEnv', () => {
  const env = {
    EMBEDDING_URL: 'http://tei:8080',
    EMBEDDING_MODEL: 'm',
    EMBEDDING_MODEL_REVISION: 'r',
    EMBEDDING_MIN_SIMILARITY: '0.82',
  };

  it('EMBEDDING_URL がなければ null（管理画面で決める）', () => {
    expect(semanticSearchFromEnv({})).toBeNull();
    expect(semanticSearchFromEnv({ ...env, EMBEDDING_URL: '' })).toBeNull();
  });

  it('EMBEDDING_ で始まる 4 つから設定を作る', () => {
    const settings = { url: 'http://tei:8080', model: 'm', revision: 'r', minSimilarity: 0.82 };
    expect(semanticSearchFromEnv(env)).toEqual(settings);
    for (const [value, minSimilarity] of [
      [' -1 ', -1],
      ['1', 1],
    ] as const) {
      expect(semanticSearchFromEnv({ ...env, EMBEDDING_MIN_SIMILARITY: value })).toEqual({
        ...settings,
        minSimilarity,
      });
    }
  });

  it('EMBEDDING_URL があってモデルの名前かリビジョンがなければ、起動をやめる（どのモデルの埋め込みか記録できない）', () => {
    for (const name of ['EMBEDDING_MODEL', 'EMBEDDING_MODEL_REVISION']) {
      expect(() => semanticSearchFromEnv({ ...env, [name]: '' })).toThrow(name);
    }
  });

  it('類似度の下限が空・数でない・-1 から 1 の外なら、起動をやめる（分かれ方はモデルで違うので、既定の値を置かない）', () => {
    for (const value of [undefined, '', ' ', 'abc', 'Infinity', 'NaN', '1.5', '-1.01']) {
      expect(() => semanticSearchFromEnv({ ...env, EMBEDDING_MIN_SIMILARITY: value })).toThrow(
        'EMBEDDING_MIN_SIMILARITY',
      );
    }
  });
});
