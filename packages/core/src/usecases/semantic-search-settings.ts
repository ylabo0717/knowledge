import {
  EmbeddingConnectionError,
  type EmbeddingFailureReason,
  type EmbeddingServer,
  type SemanticSearchSettings,
} from '../domain/embedding-server.js';
import type { Viewer } from '../domain/note.js';
import type {
  Clock,
  Embedder,
  EmbeddingConnector,
  OutboundPolicy,
  SettingGroupRepository,
} from '../ports/index.js';
import { isAdmin } from './admin.js';
import type { EmbeddingSource } from './embeddings.js';

/** 意味検索の設定を読み、推論サーバーにつなぐのに要るもの */
export interface SemanticSearchSettingsDeps {
  settingGroups: SettingGroupRepository;
  outbound: OutboundPolicy;
  embeddingServer: {
    /** 環境変数で決めた設定。あれば管理画面の設定より優先し、画面では変えられない */
    env: SemanticSearchSettings | null;
    connector: EmbeddingConnector;
  };
}

/**
 * 意味検索の設定の初期値（環境変数でも画面でも決めていないとき）。url が空なので使わない。
 * モデルと類似度の下限は、照合と評価を済ませた組（deploy/README.md「意味検索」）
 */
export const INITIAL_SEMANTIC_SEARCH_SETTINGS: SemanticSearchSettings = {
  url: '',
  model: 'cl-nagoya/ruri-v3-130m',
  revision: 'e3114c6ee10dbab8b4b235fbc6dcf9dd4d5ac1a6',
  minSimilarity: 0.82,
};

const settingsOf = async (deps: SemanticSearchSettingsDeps): Promise<SemanticSearchSettings> =>
  deps.embeddingServer.env ??
  (await deps.settingGroups.get('semanticSearch')) ??
  INITIAL_SEMANTIC_SEARCH_SETTINGS;

/**
 * 推論サーバーにつなぐ口。管理画面で決めた URL には、運用者が許していなければつながない。保存したあとで許さなくなることも
 * あるので、保存するときだけでなく使うたびに照合する。環境変数の URL は運用者が決めたものなので照合しない
 */
function connectorOf({
  outbound,
  embeddingServer: { env, connector },
}: SemanticSearchSettingsDeps): EmbeddingConnector {
  if (env !== null) return connector;
  const refused = () =>
    new EmbeddingConnectionError(
      'host_not_allowed',
      '推論サーバーのホストが OUTBOUND_ALLOWED_HOSTS にない',
    );
  return {
    connect: (server) => {
      const embedder = connector.connect(server);
      if (outbound.allows(server.url)) return embedder;
      return { model: embedder.model, embed: () => Promise.reject(refused()) };
    },
    check: async (server) => {
      if (!outbound.allows(server.url)) throw refused();
      await connector.check(server);
    },
    checkModel: async (server) => {
      if (!outbound.allows(server.url)) throw refused();
      await connector.checkModel(server);
    },
  };
}

/** いま効いている、埋め込みを作る口と類似度の下限。意味検索を使わなければ null */
export async function currentEmbedding(
  deps: SemanticSearchSettingsDeps,
): Promise<{ embedder: Embedder; minSimilarity: number } | null> {
  const { minSimilarity, ...server } = await settingsOf(deps);
  if (server.url === '') return null;
  return { embedder: connectorOf(deps).connect(server), minSimilarity };
}

/** 索引を作るときに使う、埋め込みを作る口と、作っている間も設定が同じかを確かめる口。意味検索を使わなければ null */
export async function embeddingForIndex(
  deps: SemanticSearchSettingsDeps,
): Promise<{ embedder: Embedder; source: EmbeddingSource } | null> {
  const connector = connectorOf(deps);
  const { url, model, revision } = await settingsOf(deps);
  if (url === '') return null;
  const server = { url, model, revision };
  return {
    embedder: connector.connect(server),
    source: {
      checkModel: () => connector.checkModel(server),
      isCurrent: async () => sameServer(await settingsOf(deps), server),
    },
  };
}

/** 管理画面で見る意味検索の設定 */
export interface SemanticSearchSettingsView {
  settings: SemanticSearchSettings;
  /** 環境変数（EMBEDDING_URL など）で決めていて、画面では変えられない */
  managedByEnv: boolean;
}

const viewOf = async (deps: SemanticSearchSettingsDeps): Promise<SemanticSearchSettingsView> => ({
  settings: await settingsOf(deps),
  managedByEnv: deps.embeddingServer.env !== null,
});

export async function getSemanticSearchSettings(
  deps: SemanticSearchSettingsDeps,
  viewer: Viewer,
): Promise<SemanticSearchSettingsView | 'forbidden'> {
  return isAdmin(viewer) ? viewOf(deps) : 'forbidden';
}

const sameServer = (a: EmbeddingServer, b: EmbeddingServer) =>
  a.url === b.url && a.model === b.model && a.revision === b.revision;
const sameSettings = (a: SemanticSearchSettings, b: SemanticSearchSettings) =>
  sameServer(a, b) && a.minSimilarity === b.minSimilarity;

/**
 * - changed: base を見たあとにほかの管理者が変えていて、何も変えなかった。current はいまの設定
 * - managed_by_env: 環境変数で決めている
 * - host_not_allowed: 運用者が送信を許していないホスト
 */
export type SemanticSearchSettingsUpdateResult =
  | { kind: 'saved'; view: SemanticSearchSettingsView }
  | { kind: 'changed'; current: SemanticSearchSettingsView }
  | { kind: 'managed_by_env' }
  | { kind: 'host_not_allowed' }
  | { kind: 'forbidden' };

/** 意味検索の設定を next に変える。base は変える人が見ていた設定で、ログインの設定と同じく、いまの設定と照合する */
export async function updateSemanticSearchSettings(
  deps: SemanticSearchSettingsDeps & { clock: Clock },
  viewer: Viewer,
  next: SemanticSearchSettings,
  base: SemanticSearchSettings,
): Promise<SemanticSearchSettingsUpdateResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  if (deps.embeddingServer.env !== null) return { kind: 'managed_by_env' };
  if (next.url !== '' && !deps.outbound.allows(next.url)) return { kind: 'host_not_allowed' };
  const stored = await deps.settingGroups.get('semanticSearch');
  const current = stored ?? INITIAL_SEMANTIC_SEARCH_SETTINGS;
  const saved = { kind: 'saved', view: { settings: next, managedByEnv: false } } as const;
  // もう送った内容になっていれば、もとが違っても成功にする（応答だけが届かなかった保存の送り直し）
  if (sameSettings(current, next)) return saved;
  if (!sameSettings(current, base)) {
    return { kind: 'changed', current: { settings: current, managedByEnv: false } };
  }
  const updated = await deps.settingGroups.update('semanticSearch', next, stored, {
    actorId: viewer.userId,
    action: 'settings.semantic_search_changed',
    targetId: null,
    detail: JSON.stringify(next),
    at: deps.clock.now(),
  });
  if (updated) return saved;
  // 読んでから書くまでの間に、ほかの管理者が変えた。いまの設定ともう一度照合する
  return updateSemanticSearchSettings(deps, viewer, next, base);
}

/** 推論サーバーを使えなかったわけ */
export interface EmbeddingFailure {
  reason: EmbeddingFailureReason;
  actual: EmbeddingConnectionError['actual'];
}

/**
 * - done: 推論サーバーで埋め込んでみた。failure は使えなかったわけで、使えれば null
 * - not_configured: まだ設定していない
 */
export type EmbeddingCheckResult =
  | { kind: 'done'; failure: EmbeddingFailure | null }
  | { kind: 'not_configured' }
  | { kind: 'forbidden' };

/** 推論サーバーを使えるかを確かめる。draft があればそれを保存せずに使い、なければいま効いている設定を使う */
export async function checkEmbedding(
  deps: SemanticSearchSettingsDeps,
  viewer: Viewer,
  draft: SemanticSearchSettings | null,
): Promise<EmbeddingCheckResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const { url, model, revision } = deps.embeddingServer.env ?? draft ?? (await settingsOf(deps));
  if (url === '') return { kind: 'not_configured' };
  try {
    await connectorOf(deps).check({ url, model, revision });
    return { kind: 'done', failure: null };
  } catch (error) {
    if (!(error instanceof EmbeddingConnectionError)) throw error;
    return { kind: 'done', failure: { reason: error.reason, actual: error.actual } };
  }
}
