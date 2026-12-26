import { describe, expect, it } from 'vitest';
import {
  EmbeddingConnectionError,
  type EmbeddingServer,
  type SemanticSearchSettings,
} from '../domain/embedding-server.js';
import type { Viewer } from '../domain/note.js';
import type { Embedder } from '../ports/index.js';
import { memorySettingGroup } from './memory-setting-group.js';
import {
  checkEmbedding,
  currentEmbedding,
  embeddingForIndex,
  getSemanticSearchSettings,
  INITIAL_SEMANTIC_SEARCH_SETTINGS as initial,
  updateSemanticSearchSettings,
} from './semantic-search-settings.js';

const now = new Date('2026-12-25T10:00:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'u-1', role: 'admin' };
const member: Viewer = { ...admin, role: 'member' };
const settings: SemanticSearchSettings = {
  url: 'http://tei:8080',
  model: 'm',
  revision: 'r-1',
  minSimilarity: 0.5,
};
const server: EmbeddingServer = { url: settings.url, model: 'm', revision: 'r-1' };

function setup(
  stored: SemanticSearchSettings | null = null,
  env: SemanticSearchSettings | null = null,
  allows: (url: string) => boolean = () => true,
) {
  const { settingGroups, state, audits } = memorySettingGroup('semanticSearch', stored);
  const checked: EmbeddingServer[] = [];
  const connector = {
    connect: (to: EmbeddingServer) => ({ to }) as unknown as Embedder,
    check: async (to: EmbeddingServer) => {
      checked.push(to);
    },
    checkModel: async (to: EmbeddingServer) => {
      checked.push(to);
    },
  };
  const deps = {
    settingGroups,
    outbound: { allows },
    embeddingServer: { env, connector },
    clock: { now: () => now },
  };
  return { deps, state, audits, checked };
}

describe('currentEmbedding', () => {
  it('環境変数で決めた設定を、管理画面の設定より優先する。どちらもないか、URL が空なら使わない', async () => {
    expect(await currentEmbedding(setup().deps)).toBeNull();
    expect(await currentEmbedding(setup({ ...settings, url: '' }).deps)).toBeNull();
    expect(await currentEmbedding(setup(settings).deps)).toEqual({
      embedder: { to: server },
      minSimilarity: 0.5,
    });
    const env = { ...settings, url: 'http://env:8080', minSimilarity: 0.9 };
    expect(await currentEmbedding(setup(settings, env).deps)).toEqual({
      embedder: { to: { ...server, url: env.url } },
      minSimilarity: 0.9,
    });
  });
});

describe('embeddingForIndex', () => {
  it('読んだ設定のサーバーでモデルを確かめ、サーバーかモデルが変わるか使わなくなれば、いまの設定でないと答える', async () => {
    expect(await embeddingForIndex(setup().deps)).toBeNull();
    const { deps, state, checked } = setup(settings);
    const embedding = await embeddingForIndex(deps);
    if (embedding === null) throw new Error('設定があるのに使わない');
    expect(embedding.embedder).toEqual({ to: server });
    await embedding.source.checkModel();
    expect(checked).toEqual([server]);
    state.stored = { ...settings, minSimilarity: 0.9 };
    expect(await embedding.source.isCurrent()).toBe(true);
    for (const changes of [{ url: '' }, { model: 'b' }, { revision: 'b' }]) {
      state.stored = { ...settings, ...changes };
      expect(await embedding.source.isCurrent()).toBe(false);
    }
  });
});

describe('updateSemanticSearchSettings', () => {
  it('管理者だけが変えられ、変えたら監査ログに残す', async () => {
    const { deps, state, audits } = setup();
    expect(await getSemanticSearchSettings(deps, member)).toBe('forbidden');
    expect(await updateSemanticSearchSettings(deps, member, settings, initial)).toEqual({
      kind: 'forbidden',
    });
    expect(await getSemanticSearchSettings(deps, admin)).toEqual({
      settings: initial,
      managedByEnv: false,
    });
    expect(await updateSemanticSearchSettings(deps, admin, settings, initial)).toEqual({
      kind: 'saved',
      view: { settings, managedByEnv: false },
    });
    expect(state.stored).toEqual(settings);
    expect(audits).toEqual([
      {
        actorId: 'u-1',
        action: 'settings.semantic_search_changed',
        targetId: null,
        detail: JSON.stringify(settings),
        at: now,
      },
    ]);
  });

  it('見ていた設定と違えば何も変えない。もう送った内容になっていれば、監査ログに残さず保存済みにする', async () => {
    const { deps, state, audits } = setup(settings);
    const view = { settings, managedByEnv: false };
    for (const changes of [
      { url: 'http://b:8080' },
      { model: 'b' },
      { revision: 'b' },
      { minSimilarity: 0.1 },
    ]) {
      const next = { ...settings, ...changes };
      expect(await updateSemanticSearchSettings(deps, admin, next, initial)).toEqual({
        kind: 'changed',
        current: view,
      });
    }
    expect(await updateSemanticSearchSettings(deps, admin, settings, initial)).toEqual({
      kind: 'saved',
      view,
    });
    expect(state.stored).toEqual(settings);
    expect(audits).toEqual([]);
  });

  it('環境変数で決めていれば変えられない', async () => {
    const { deps } = setup(null, settings);
    expect(await updateSemanticSearchSettings(deps, admin, initial, settings)).toEqual({
      kind: 'managed_by_env',
    });
    expect(await getSemanticSearchSettings(deps, admin)).toEqual({ settings, managedByEnv: true });
  });
});

describe('checkEmbedding', () => {
  it('打った内容か、いま効いている設定で確かめ、だめならわけを返す', async () => {
    const { deps, checked } = setup(settings);
    const draft = { ...settings, url: 'http://b:8080' };
    expect(await checkEmbedding(deps, admin, draft)).toEqual({ kind: 'done', failure: null });
    expect(await checkEmbedding(deps, admin, null)).toEqual({ kind: 'done', failure: null });
    expect(checked).toEqual([{ ...server, url: draft.url }, server]);
    const actual = { model: 'other', revision: 'r-2' };
    deps.embeddingServer.connector.check = async () => {
      throw new EmbeddingConnectionError('model_mismatch', '違う', actual);
    };
    expect(await checkEmbedding(deps, admin, null)).toEqual({
      kind: 'done',
      failure: { reason: 'model_mismatch', actual },
    });
  });

  it('管理者だけが使え、設定していなければ、していないと返す。環境変数で決めていれば、打った内容は使わない', async () => {
    expect(await checkEmbedding(setup(settings).deps, member, null)).toEqual({ kind: 'forbidden' });
    expect(await checkEmbedding(setup().deps, admin, null)).toEqual({ kind: 'not_configured' });
    expect(await checkEmbedding(setup(settings).deps, admin, initial)).toEqual({
      kind: 'not_configured',
    });
    const { deps, checked } = setup(null, settings);
    await checkEmbedding(deps, admin, { ...settings, url: 'http://b:8080' });
    expect(checked).toEqual([server]);
  });
});

describe('運用者が決めた送信先', () => {
  const allows = (url: string) => url !== 'http://other:8080';
  const other = { ...settings, url: 'http://other:8080' };

  it('許していないサーバーは保存できず、確認もつながずに断る。空にするのはいつでもできる', async () => {
    const { deps, state, audits, checked } = setup(null, null, allows);
    expect(await updateSemanticSearchSettings(deps, admin, other, initial)).toEqual({
      kind: 'host_not_allowed',
    });
    expect(await checkEmbedding(deps, admin, other)).toEqual({
      kind: 'done',
      failure: { reason: 'host_not_allowed', actual: null },
    });
    expect(state.stored).toBeNull();
    expect(audits).toEqual([]);
    expect(checked).toEqual([]);

    const saved = setup(other, null, allows);
    const off = { ...other, url: '' };
    expect(await updateSemanticSearchSettings(saved.deps, admin, off, other)).toMatchObject({
      kind: 'saved',
    });
  });

  it('保存したあとで許さなくなったサーバーには、ノートの文も検索した言葉も送らない', async () => {
    const { deps, checked } = setup(other, null, allows);
    const refused = { reason: 'host_not_allowed' };
    const current = await currentEmbedding(deps);
    await expect(current?.embedder.embed(['言葉'])).rejects.toMatchObject(refused);
    const index = await embeddingForIndex(deps);
    await expect(index?.source.checkModel()).rejects.toMatchObject(refused);
    await expect(index?.embedder.embed(['本文'])).rejects.toMatchObject(refused);
    expect(checked).toEqual([]);
  });

  it('環境変数で決めたサーバーは、運用者が決めたものなので照合しない', async () => {
    const { deps, checked } = setup(null, other, allows);
    expect(await checkEmbedding(deps, admin, null)).toEqual({ kind: 'done', failure: null });
    expect((await currentEmbedding(deps))?.embedder).toEqual({ to: { ...server, url: other.url } });
    expect(checked).toEqual([{ ...server, url: other.url }]);
  });
});
