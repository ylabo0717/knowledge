import {
  MemoryApiTokenRepository,
  MemoryAttachmentRepository,
  MemoryAuditLogRepository,
  MemoryBookmarkRepository,
  MemoryBookRepository,
  MemoryCommentRepository,
  MemoryEventOutbox,
  MemoryFeedRepository,
  MemoryFollowRepository,
  MemoryLikeRepository,
  MemoryLinkCardRepository,
  MemoryLoginAttemptRepository,
  MemoryLoginCodeRepository,
  MemoryMailer,
  MemoryManualRepository,
  MemoryNoteRepository,
  MemoryNoteViewRepository,
  MemoryNotificationRepository,
  MemoryObjectStorage,
  MemoryOperationRequestRepository,
  MemoryPeerReviewRepository,
  MemoryReviewRepository,
  MemorySearchIndex,
  MemorySessionRepository,
  MemorySettingGroupRepository,
  MemorySiteSettingsRepository,
  MemorySuggestionRepository,
  MemoryUsageEventRepository,
  MemoryUsageStatsRepository,
  MemoryUserRepository,
  MemoryWebhookRepository,
  memoryMailServer,
  memorySemanticSearch,
  memorySsoServer,
  uuidV7Ids,
} from '@knowledge/adapters';
import type { TokenScope, UserRole } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from './app.js';
import confirmationTests from './confirmation-tests.json' with { type: 'json' };
import { type Endpoint, endpointsOf, type Operation, png } from './testing.js';

/**
 * GET /openapi.json だけを頼りに作った要求が、実際の API で文書のとおりに扱われるかを確かめる。
 * 操作は文書から数え上げるので、操作を足すとここでも確かめられる
 */

const now = new Date('2026-12-21T10:00:00+09:00');

/** メモリーに持つ依存で API を組み立て、alice として送る要求のヘッダーを作れるようにする */
function setup() {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const suggestions = new MemorySuggestionRepository(users, { forSuggestion: () => null });
  const reviews = new MemoryReviewRepository(users, { forSuggestion: () => null }, suggestions);
  const peerReviews = new MemoryPeerReviewRepository(
    users,
    new MemoryNoteRepository(users),
    suggestions,
  );
  const app = createApp({
    notes: new MemoryNoteRepository(users),
    attachments: new MemoryAttachmentRepository([], users.storageCleanups),
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    search: new MemorySearchIndex(users),
    outbox: new MemoryEventOutbox([]),
    jobs: { lastCompletedAt: async () => null },
    feed: new MemoryFeedRepository(),
    linkCards: new MemoryLinkCardRepository(),
    likes: new MemoryLikeRepository(),
    bookmarks: new MemoryBookmarkRepository(),
    books: new MemoryBookRepository(users),
    manual: new MemoryManualRepository(),
    follows: new MemoryFollowRepository(users),
    comments: new MemoryCommentRepository(users),
    suggestions,
    reviews,
    peerReviews,
    notifications: new MemoryNotificationRepository(),
    views: new MemoryNoteViewRepository(),
    usage: new MemoryUsageEventRepository(),
    usageStats: new MemoryUsageStatsRepository(),
    tokens,
    operationRequests: new MemoryOperationRequestRepository(tokens),
    loginCodes: new MemoryLoginCodeRepository(),
    mailer: new MemoryMailer(),
    mailServer: memoryMailServer(),
    ...memorySemanticSearch(),
    ssoServer: memorySsoServer(),
    users,
    auditLogs: new MemoryAuditLogRepository(users),
    webhooks: new MemoryWebhookRepository(users),
    siteSettings: new MemorySiteSettingsRepository(users),
    adminEmails: new Set<string>(),
    settingGroups: new MemorySettingGroupRepository(users),
    loginEnv: { emailDomains: ['example.com'] },
    sessions,
    loginAttempts: new MemoryLoginAttemptRepository(),
    ids: uuidV7Ids,
    clock: { now: () => now },
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown) => ({
        html: markdown,
        links: [],
        headings: [],
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
      }),
    },
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });
  users.insert({ handle: 'bob' });
  const token = (scopes: TokenScope[], role: UserRole = 'member') => {
    const userId = users.insert({ handle: 'alice', role });
    tokens.insert({ secret: 'secret', userId, scopes, expiresAt: null, revokedAt: null });
    return { authorization: 'Bearer secret' };
  };
  /** 画面からの要求。ブラウザーは同じオリジンへの要求に Sec-Fetch-Site を付ける */
  const session = async (role: UserRole = 'member', confirmedAt: Date | null = now) => {
    const userId = users.insert({ handle: 'alice', role });
    const expiresAt = new Date(now.getTime() + 86_400_000);
    const secret = await sessions.create({ userId, expiresAt, confirmedAt });
    return { cookie: `__Host-knowledge-session=${secret}`, 'sec-fetch-site': 'same-origin' };
  };
  /** alice が編集画面から頼んだレビューの、PC の側に渡した秘密の値 */
  const reviewGrant = async () => {
    const { secret } = await reviews.start<never>(uuidV7Ids.newId(), () => ({
      ...{ id: uuidV7Ids.newId(), requesterId: users.insert({ handle: 'alice' }) },
      ...{
        agent: 'codex',
        focus: [],
        instruction: null,
        baseVersion: 0,
        scope: null,
        body: '本文',
      },
      ...{ createdAt: now, expiresAt: new Date(now.getTime() + 900_000) },
    }));
    return { authorization: `Bearer ${secret}` };
  };
  return { app, token, session, reviewGrant };
}
type Setup = ReturnType<typeof setup>;

const doc = (await (await setup().app.request('/api/v1/openapi.json')).json()) as {
  servers: { url: string }[];
  paths: Record<string, Record<string, Operation>>;
};
const endpoints = endpointsOf(doc);
const byName = endpoints.map((endpoint) => [endpoint.name, endpoint] as const);
const endpointOf = (name: string): Endpoint => {
  const found = byName.find(([key]) => key === name);
  if (found === undefined) throw new Error(`文書に ${name} がない`);
  return found[1];
};

/** 必須のパラメーターに入れる値。ノートなどの ID は、どれもないもの */
const PARAMETERS: Record<string, string | string[]> = {
  id: '019b0000-0000-7000-8000-000000000000',
  secret: 'no-such-secret',
  tokenId: '019b0000-0000-7000-8000-000000000000',
  suggestionId: '019b0000-0000-7000-8000-000000000000',
  reviewId: '019b0000-0000-7000-8000-000000000000',
  from: '019b0000-0000-7000-8000-000000000000',
  number: '1',
  year: '2025',
  revision: '1',
  tag: 'api',
  handle: 'bob',
  relationId: 'r-1',
  slug: 'getting-started',
  batchId: '019b0000-0000-7000-8000-000000000000',
  locale: 'ja',
  kind: 'approved',
  q: '検索',
  ids: ['019b0000-0000-7000-8000-000000000000'],
  noteIds: ['019b0000-0000-7000-8000-000000000000'],
  'if-match': '"0"',
  metric: 'active_users',
  unit: 'week',
};

const mailTexts = {
  ja: { subject: '件名', text: '本文' },
  en: { subject: 'Subject', text: 'Text' },
};

const mailSettings = {
  host: '',
  port: 587,
  security: 'starttls',
  username: '',
  fromAddress: '',
  fromName: '',
};

const ssoSettings = { issuer: '', clientId: '', trustEmail: false };

const semanticSearchSettings = { url: '', model: '', revision: '', minSimilarity: 0.5 };

/** 本文を送る操作の本文 */
const BODIES: Record<string, Record<string, unknown>> = {
  'PATCH /notes/{id}/task-marks': { add: ['3:abc#1'], remove: [] },
  'PUT /me/read-batches/{batchId}': { openedAt: '2026-12-01T00:00:00.000Z' },
  'POST /me/notes.zip': { mode: 'all' },
  'POST /download-urls': { path: '/files/f-1/a.png' },
  'POST /notes/title-candidates': { titles: ['環境構築'] },
  'POST /notes': { title: '題', markdown: '本文' },
  'PATCH /notes/{id}': { markdown: '書き直した本文' },
  'PATCH /notes/{id}/draft/section': { heading: '手順', newText: '書き直した節' },
  'PATCH /notes/{id}/draft/relations': { remove: ['relation-1'] },
  'POST /notes/{id}/edit-suggestions': { original: '本文', replacement: '文', reason: '短くする' },
  'POST /notes/{id}/relation-suggestions': {
    kind: 'supplements',
    source: { evidence: '一' },
    target: { noteId: '019b0000-0000-7000-8000-000000000000', revision: 1, evidence: '二' },
    reason: '詳しい手順がある',
  },
  'POST /notes/{id}/edit-suggestions/{suggestionId}/apply': {},
  'POST /notes/{id}/edit-suggestions/{suggestionId}/close': { outcome: 'declined' },
  'POST /notes/{id}/reader-suggestions': {
    exact: '本文',
    prefix: '',
    suffix: '',
    revision: 1,
    replacement: '文',
  },
  'POST /notes/{id}/reviews': { agent: 'codex', focus: [], instruction: null, scope: null },
  'POST /notes/{id}/peer-reviews': { reviewers: ['bob'] },
  'POST /peer-reviews/{reviewId}/suggestions': { reason: '手順が足りない' },
  'POST /notes/{id}/views': {},
  'POST /notes/{id}/publish': { visibility: 'public', publishedRevision: null },
  'PUT /notes/{id}/visibility': { visibility: 'private', publishedRevision: null },
  'PUT /notes/{id}/readers/{handle}': { publishedRevision: null },
  'PUT /notes/{id}/co-editors/{handle}': {},
  'POST /notes/{id}/takeover': { sessionGeneration: 0 },
  'PUT /notes/{id}/accepts-comments': { acceptsComments: false },
  'PUT /notes/{id}/bookmark': { bookId: '00000000-0000-4000-8000-000000000001' },
  'PUT /notes/{id}/bookmark/review': { revision: 1, bookmarkedAt: '2026-12-15T01:00:00Z' },
  'PUT /notes/{id}/status': { status: 'outdated' },
  'POST /notes/{id}/restore': { trashGeneration: 1 },
  'POST /notes/{id}/revisions/{number}/restore': {},
  'POST /notes/{id}/comments': { body: 'コメント' },
  'PATCH /comments/{id}': { baseVersion: 0, body: 'コメント' },
  'POST /books': { title: '本' },
  'PATCH /books/{id}': { title: '本' },
  'POST /attachments': { file: png() },
  'POST /attachments/uploads/{secret}': { file: png() },
  'POST /preview': { markdown: '本文' },
  'POST /notifications/seen': { through: '019b0000-0000-7000-8000-000000000000' },
  'POST /notifications/read': { through: '019b0000-0000-7000-8000-000000000000' },
  'POST /usage-events': {
    id: '019b0000-0000-7000-8000-000000000000',
    kind: 'stumble',
    code: 'PAGE_ERROR',
  },
  'POST /auth/code': { email: 'alice@example.com' },
  'POST /auth/login': { code: '123456' },
  'POST /auth/login-link': { token: 'x' },
  'PATCH /me': { editorMode: 'live', locale: 'en' },
  'PUT /me/avatar': { file: png() },
  'PUT /me/picked-notes': { baseNoteIds: [], noteIds: [] },
  'POST /users/match': { entries: ['ボブ'] },
  'POST /users/names': { handles: ['bob'] },
  'POST /me/tokens': { name: '連携', scopes: ['notes:read'], expiresInDays: 90 },
  'POST /me/tokens/{tokenId}/revert': { since: null },
  'POST /operation-requests': { operation: 'me.tokens.list' },
  'POST /operation-requests/{id}/approve': { seen: '' },
  'PATCH /admin/users/{id}': { role: 'member' },
  'POST /admin/users/{id}/transfer-notes': { to: 'alice' },
  'POST /admin/webhooks': { url: 'https://search.example.com/hooks' },
  'PATCH /admin/settings': {
    defaultEditorMode: 'live',
    searchParaphrases: [],
    fileMaxMib: 100,
    uploadQuotaGib: null,
    showProfileEmail: false,
    linkCards: true,
    linkCardExcludedHosts: [],
    timeZone: 'Asia/Tokyo',
    base: {
      defaultEditorMode: 'live',
      searchParaphrases: [],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
    },
  },
  'PATCH /admin/settings/login': {
    emailDomains: ['example.com'],
    requireApproval: false,
    emailGuide: '',
    base: { emailDomains: ['example.com'], requireApproval: false, emailGuide: '' },
  },
  'PATCH /admin/settings/mail': { ...mailSettings, base: mailSettings },
  'PATCH /admin/settings/sso': { ...ssoSettings, base: ssoSettings },
  'POST /admin/settings/sso/check': { settings: ssoSettings },
  'PATCH /admin/settings/usage-records': {
    keepSearchWords: true,
    retentionDays: null,
    base: { keepSearchWords: true, retentionDays: null },
  },
  'PATCH /admin/settings/site-guide': { ja: 'a', en: 'b', base: { ja: 'a', en: 'b' } },
  'PATCH /admin/settings/announcement': { message: '', base: { message: '' } },
  'PATCH /admin/settings/semantic-search': {
    ...semanticSearchSettings,
    base: semanticSearchSettings,
  },
  'POST /admin/settings/semantic-search/check': { settings: semanticSearchSettings },
  'POST /admin/settings/mail/test': { settings: mailSettings },
  'PATCH /admin/settings/mail-templates/{kind}': { ...mailTexts, base: mailTexts },
  'POST /admin/settings/mail-templates/{kind}/preview': mailTexts,
};

/** JSON ではファイルを Base64 の文字列にし、multipart では項目ごとに入れる */
async function encode(mediaType: string, body: Record<string, unknown>): Promise<RequestInit> {
  if (mediaType === 'application/x-www-form-urlencoded') {
    return {
      body: new URLSearchParams(Object.entries(body).map(([name, value]) => [name, String(value)])),
    };
  }
  if (mediaType === 'multipart/form-data') {
    const form = new FormData();
    for (const [name, value] of Object.entries(body)) {
      form.set(name, value instanceof File ? value : String(value));
    }
    return { body: form };
  }
  const entries = Object.entries(body).map(async ([name, value]) => [
    name,
    value instanceof File ? Buffer.from(await value.arrayBuffer()).toString('base64') : value,
  ]);
  return {
    headers: { 'content-type': mediaType },
    body: JSON.stringify(Object.fromEntries(await Promise.all(entries))),
  };
}

/** 文書が必須とするパラメーターと本文だけを付けて送る。配列のクエリーは、文書の名前のまま値ごとに繰り返す */
async function send(
  { app }: Setup,
  { method, path, operation }: Endpoint,
  caller: Record<string, string>,
  {
    parameters = {},
    mediaType = Object.keys(operation.requestBody?.content ?? {})[0],
  }: { parameters?: Record<string, string>; mediaType?: string } = {},
): Promise<Response> {
  let url = path;
  const query = new URLSearchParams();
  const headers = new Headers(caller);
  for (const { name, in: where } of (operation.parameters ?? []).filter((p) => p.required)) {
    const value =
      parameters[name] ??
      (path === '/me/avatar' && name === 'if-match' ? '"none"' : undefined) ??
      (method === 'DELETE' && path === '/notes/{id}' && name === 'if-match'
        ? `"0:0:${'0'.repeat(64)}"`
        : undefined) ??
      PARAMETERS[name.replace(/\[\]$/, '')];
    if (value === undefined) throw new Error(`${method} ${path} の ${name} に入れる値がない`);
    if (where === 'path') url = url.replace(`{${name}}`, encodeURIComponent(String(value)));
    else if (where === 'header') headers.set(name, String(value));
    else for (const item of [value].flat()) query.append(name, item);
  }
  let init: RequestInit = {};
  if (mediaType !== undefined) {
    const body = BODIES[`${method} ${path}`];
    if (body === undefined) throw new Error(`${method} ${path} の本文がない`);
    init = await encode(mediaType, body);
    for (const [name, value] of new Headers(init.headers)) headers.set(name, value);
  }
  return app.request(`${doc.servers[0]?.url}${url}?${query}`, { ...init, method, headers });
}

/** 要求を送る人。scheme は文書の securitySchemes の名前、grants はその人が持つスコープか役割 */
const CALLERS: Record<
  string,
  {
    scheme: string | null;
    grants: string[];
    headers: (s: Setup) => Record<string, string> | Promise<Record<string, string>>;
  }
> = {
  認証なし: { scheme: null, grants: [], headers: () => ({ 'sec-fetch-site': 'same-origin' }) },
  スコープのないトークン: { scheme: 'bearerAuth', grants: [], headers: (s) => s.token([]) },
  'notes:read のトークン': {
    scheme: 'bearerAuth',
    grants: ['notes:read'],
    headers: (s) => s.token(['notes:read']),
  },
  'notes:suggest のトークン': {
    scheme: 'bearerAuth',
    grants: ['notes:read', 'notes:suggest'],
    headers: (s) => s.token(['notes:suggest']),
  },
  'notes:draft のトークン': {
    scheme: 'bearerAuth',
    grants: ['notes:read', 'notes:draft'],
    headers: (s) => s.token(['notes:draft']),
  },
  '管理者の notes:write のトークン': {
    scheme: 'bearerAuth',
    grants: ['notes:read', 'notes:draft', 'notes:write'],
    headers: (s) => s.token(['notes:write'], 'admin'),
  },
  '管理者の usage:read のトークン': {
    scheme: 'bearerAuth',
    grants: ['usage:read'],
    headers: (s) => s.token(['usage:read'], 'admin'),
  },
  '管理者でない人の usage:read のトークン': {
    scheme: 'bearerAuth',
    grants: [],
    headers: (s) => s.token(['usage:read']),
  },
  // その依頼の 2 つの口のほかは、ログインしていないのと同じ
  レビューの秘密の値: { scheme: null, grants: [], headers: (s) => s.reviewGrant() },
  セッション: { scheme: 'sessionCookie', grants: [], headers: (s) => s.session() },
  管理者のセッション: {
    scheme: 'sessionCookie',
    grants: ['admin'],
    headers: (s) => s.session('admin'),
  },
};

/** 文書の security を満たすか。並びのどれか 1 つを満たせばよく、空なら認証は要らない */
const satisfies = (
  { security = [] }: Operation,
  { scheme, grants }: { scheme: string | null; grants: string[] },
) =>
  security.length === 0 ||
  security.some(
    (requirement) =>
      scheme !== null &&
      (requirement[scheme]?.every((required) => grants.includes(required)) ?? false),
  );

describe('GET /openapi.json の文書どおりに送る', () => {
  it.each(byName)('%s の security を満たす人だけを通す', async (_, endpoint) => {
    const expected: Record<string, string> = {};
    const actual: Record<string, string> = {};
    for (const [name, caller] of Object.entries(CALLERS)) {
      const s = setup();
      const res = await send(s, endpoint, await caller.headers(s));
      const code = res.status >= 400 ? ((await res.json()) as { code: string }).code : '';
      actual[name] = code === 'UNAUTHORIZED' || code === 'FORBIDDEN' ? code : '通す';
      if (satisfies(endpoint.operation, caller)) expected[name] = '通す';
      else expected[name] = caller.scheme === null ? 'UNAUTHORIZED' : 'FORBIDDEN';
    }
    expect(actual).toEqual(expected);
  });

  it('下書きまでのトークンで書けるのは、下書きと、下書きに使う添付とプレビューだけ', () => {
    // 操作を足して writer でなく drafter にしたときに、公開や共有に当たらないかを必ず見直すよう、すべて並べる
    const drafting = endpoints.filter(({ operation }) =>
      operation.security?.some(({ bearerAuth }) => bearerAuth?.includes('notes:draft')),
    );
    expect(drafting.map(({ name }) => name).toSorted()).toEqual([
      'PATCH /notes/{id}',
      'PATCH /notes/{id}/draft/relations',
      'PATCH /notes/{id}/draft/section',
      'POST /attachments',
      'POST /attachments/upload-urls',
      'POST /notes',
      'POST /preview',
    ]);
  });

  it('提案までのトークンに足すのは、提案の登録・一覧・取り下げと、確認を頼まれた原稿に返す案だけ', () => {
    const suggesting = endpoints.filter(({ operation }) =>
      operation.security?.some(({ bearerAuth }) => bearerAuth?.includes('notes:suggest')),
    );
    expect(suggesting.map(({ name }) => name).toSorted()).toEqual([
      'GET /notes/{id}/edit-suggestions',
      'POST /notes/{id}/edit-suggestions',
      'POST /notes/{id}/edit-suggestions/{suggestionId}/withdraw',
      'POST /notes/{id}/relation-suggestions',
      'POST /peer-reviews/{reviewId}/suggestions',
      'POST /peer-reviews/{reviewId}/suggestions/{suggestionId}/withdraw',
    ]);
  });

  it.each(byName)('%s を、必須のものをそろえて送れば形の誤りで断られない', async (_, endpoint) => {
    const mediaTypes = Object.keys(endpoint.operation.requestBody?.content ?? {});
    for (const mediaType of mediaTypes.length === 0 ? [undefined] : mediaTypes) {
      const s = setup();
      const res = await send(s, endpoint, await s.session('admin'), { mediaType });
      expect([400, 413, 415, 422, 428, 500]).not.toContain(res.status);
      expect(Object.keys(endpoint.operation.responses)).toContain(String(res.status));
    }
  });

  it('重要な操作は、最近ログインしていないセッションでは断る。もともとできない人には、ログインし直させない', async () => {
    const code = async (endpoint: Endpoint, role: UserRole, confirmedAt: Date | null) => {
      const s = setup();
      const res = await send(s, endpoint, await s.session(role, confirmedAt));
      return res.status < 400 ? '' : ((await res.json()) as { code: string }).code;
    };
    const refused: string[] = [];
    for (const endpoint of endpoints) {
      if ((await code(endpoint, 'admin', null)) !== 'RECENT_LOGIN_REQUIRED') continue;
      refused.push(endpoint.name);
      expect(await code(endpoint, 'admin', now)).not.toBe('RECENT_LOGIN_REQUIRED');
      expect(await code(endpoint, 'member', null)).toBe(
        endpoint.name === 'POST /me/tokens' ? 'RECENT_LOGIN_REQUIRED' : 'FORBIDDEN',
      );
    }
    expect(refused).toEqual([
      'POST /me/tokens',
      'POST /admin/notes/{id}/read',
      'PATCH /admin/users/{id}',
      'POST /admin/users/{id}/approve',
      'POST /admin/users/{id}/enable',
      'POST /admin/users/{id}/transfer-notes',
      'PATCH /admin/settings/login',
      'PATCH /admin/settings/mail',
      'PATCH /admin/settings/sso',
      'PATCH /admin/settings/semantic-search',
      'PATCH /admin/settings/mail-templates/{kind}',
    ]);
  });

  it('ノートの更新・公開・Markdown の原文の取得が、トークンで成功する', async () => {
    const s = setup();
    const writer = s.token(['notes:write']);
    const draft = async (name: string, parameters: Record<string, string> = {}) => {
      const res = await send(s, endpointOf(name), writer, { parameters });
      expect(res.ok).toBe(true);
      return (await res.json()) as { id: string; version: number };
    };
    const created = await draft('POST /notes');
    const { id } = created;
    const updated = await draft('PATCH /notes/{id}', { id, 'if-match': `"${created.version}"` });
    await draft('POST /notes/{id}/publish', { id, 'if-match': `"${updated.version}"` });

    const markdown = endpointOf('GET /notes/{id}.md');
    const res = await send(s, markdown, writer, { parameters: { id } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('書き直した本文');
    expect(Object.keys(markdown.operation.responses['200']?.content ?? {})).toEqual([
      res.headers.get('content-type')?.split(';')[0],
    ]);
  });

  it.each(['GET /notes.zip', 'POST /me/notes.zip'])(
    '%s が文書のとおりの形式で成功する',
    async (name) => {
      const s = setup();
      const zip = endpointOf(name);
      const res = await send(s, zip, await s.session('admin'));
      expect(res.status).toBe(200);
      expect(Object.keys(zip.operation.responses['200']?.content ?? {})).toEqual([
        res.headers.get('content-type'),
      ]);
    },
  );

  it('文書では必須の If-Match を省くと、入力の誤り（400）ではなく 428 で知らせる', async () => {
    const s = setup();
    const writer = await s.session('admin');
    const suggester = s.token(['notes:suggest']);
    const requiring = endpoints.filter(({ operation }) =>
      operation.parameters?.some((p) => p.name === 'if-match' && p.required),
    );
    expect(requiring.map(({ name }) => name)).toEqual([
      'PATCH /notes/{id}',
      'DELETE /notes/{id}',
      'PATCH /notes/{id}/draft/section',
      'PATCH /notes/{id}/draft/relations',
      'POST /notes/{id}/publish',
      'DELETE /trash/{id}',
      'POST /notes/{id}/revisions/{number}/restore',
      'DELETE /comments/{id}',
      'POST /notes/{id}/edit-suggestions',
      'POST /notes/{id}/relation-suggestions',
      'POST /notes/{id}/edit-suggestions/{suggestionId}/apply',
      'POST /notes/{id}/reviews',
      'POST /notes/{id}/peer-reviews',
      'PATCH /books/{id}',
      'DELETE /books/{id}',
      'PUT /me/avatar',
      'DELETE /me/avatar',
    ]);
    for (const endpoint of requiring) {
      const { operation } = endpoint;
      const parameters = operation.parameters?.filter((p) => p.name !== 'if-match');
      const caller = operation.security?.some((one) => one.sessionCookie) ? writer : suggester;
      const res = await send(s, { ...endpoint, operation: { ...operation, parameters } }, caller);
      expect(res.status).toBe(428);
    }
  });

  it('添付のアップロードは 201、アイコンの差し替えは 204 で成功する', async () => {
    const s = setup();
    const session = await s.session();
    expect((await send(s, endpointOf('POST /attachments'), session)).status).toBe(201);
    expect((await send(s, endpointOf('PUT /me/avatar'), session)).status).toBe(204);
  });

  it('入力のある操作には形の誤りの 400 を、本文のある操作には大きすぎる本文の 413 を載せる', () => {
    const namesOf = (matches: (operation: Operation) => boolean) =>
      byName.flatMap(([name, { operation }]) => (matches(operation) ? [name] : []));
    expect(namesOf(({ responses }) => '400' in responses)).toEqual(
      namesOf(({ parameters = [], requestBody }) => parameters.length > 0 || !!requestBody),
    );
    expect(namesOf(({ responses }) => '413' in responses)).toEqual(
      namesOf(({ requestBody }) => !!requestBody),
    );
  });

  it('どの操作にも、要求が多すぎるときの 429 を、待つ秒数と上限の説明を付けて載せる', () => {
    const lacking = byName.flatMap(([name, { operation }]) => {
      const { headers, description = '' } = operation.responses['429'] ?? {};
      const explains = ['1 分に 600 回まで', '処理を待っているリクエストが多すぎます'].every(
        (text) => description.includes(text),
      );
      return headers?.['Retry-After'] && explains ? [] : [name];
    });
    expect(lacking).toEqual([]);
    // ログインの操作は、試行回数の上限のエラーの形も残す
    const login = endpointOf('POST /auth/login').operation.responses['429'];
    expect(JSON.stringify(login?.content)).toContain('ログインの試行回数が上限に達しました');
  });

  it('本文のない 204 の応答には、本文の形を載せない', () => {
    const noContent = byName.flatMap(([name, { operation }]) =>
      operation.responses['204'] ? [[name, operation.responses['204'].content]] : [],
    );
    expect(noContent).toContainEqual(['DELETE /me/avatar', undefined]);
    expect(noContent.filter(([, content]) => content !== undefined)).toEqual([]);
  });

  it('無効な人のメールアドレスと自己紹介はどちらも null の場合だけ応答の契約を満たす', () => {
    const endpoint = endpointOf('GET /users/{handle}');
    const documented = endpoint.operation.responses['200']?.content?.['application/json'];
    if (documented === undefined) throw new Error('プロフィールの形が文書にない');
    const userProfile = z.fromJSONSchema(documented.schema);
    const disabled = {
      id: 'u-left',
      handle: 'left',
      displayName: '利用を終了した人',
      disabled: true,
      email: null,
      introduction: null,
      pickedNotes: [],
    };
    const introduction = {
      affiliation: '開発部',
      bio: '',
      interests: [],
      interestsUpdatedAt: null,
    };
    expect(userProfile.safeParse(disabled).success).toBe(true);
    for (const field of [{ email: 'left@example.com' }, { introduction }]) {
      const profile = { ...disabled, ...field };
      expect(userProfile.safeParse({ ...profile, disabled: false }).success).toBe(true);
      expect(userProfile.safeParse(profile).success).toBe(false);
    }
  });

  it('契約に定義したエラーの応答が、文書のスキーマに合う', async () => {
    const endpoint = endpointOf('GET /notes/{id}');
    const res = await send(setup(), endpoint, {});
    expect(res.status).toBe(401);
    const documented = endpoint.operation.responses['401']?.content?.['application/problem+json'];
    if (documented === undefined) throw new Error('401 の形が文書にない');
    const parsed = z.fromJSONSchema(documented.schema).safeParse(await res.json());
    expect(parsed.error?.issues).toBeUndefined();
  });

  it('401 には、トークンで認証する方式を示す WWW-Authenticate を付ける', async () => {
    for (const name of [
      'GET /notes/{id}',
      'GET /notes/{id}.md',
      'GET /notes.zip',
      'POST /me/notes.zip',
    ]) {
      const endpoint = endpointOf(name);
      const res = await send(setup(), endpoint, { 'sec-fetch-site': 'same-origin' });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      expect(Object.keys(endpoint.operation.responses['401']?.headers ?? {})).toEqual([
        'WWW-Authenticate',
      ]);
    }
  });
});

describe('書き込み前の確認条件', () => {
  // GET 以外にはプレビューなどの照会もある。新しい操作を加えたら、確認時点の状態を必要とするか決める。
  const required: Record<string, string[]> = {
    'PATCH /notes/{id}': ['if-match'],
    'PATCH /notes/{id}/draft/section': ['if-match'],
    'PATCH /notes/{id}/draft/relations': ['if-match'],
    'DELETE /notes/{id}': ['if-match'],
    'POST /notes/{id}/revisions/{number}/restore': ['if-match'],
    'POST /notes/{id}/restore': ['trashGeneration'],
    'DELETE /trash/{id}': ['if-match'],
    'DELETE /comments/{id}': ['if-match'],
    'PATCH /comments/{id}': ['baseVersion'],
    'PUT /notes/{id}/bookmark/review': ['bookmarkedAt', 'revision'],
    'POST /notes/{id}/takeover': ['sessionGeneration'],
    'POST /notes/{id}/edit-suggestions': ['if-match'],
    'POST /notes/{id}/relation-suggestions': ['if-match'],
    'POST /notes/{id}/edit-suggestions/{suggestionId}/apply': ['if-match'],
    'POST /notes/{id}/reader-suggestions': ['revision'],
    'POST /notes/{id}/reviews': ['if-match', 'scope'],
    'POST /notes/{id}/peer-reviews': ['if-match'],
    'POST /notes/{id}/publish': ['if-match', 'publishedRevision', 'visibility'],
    'PUT /notes/{id}/visibility': ['publishedRevision', 'visibility'],
    'PUT /notes/{id}/readers/{handle}': ['publishedRevision'],
    'PATCH /books/{id}': ['if-match'],
    'DELETE /books/{id}': ['if-match'],
    'PUT /me/avatar': ['if-match'],
    'DELETE /me/avatar': ['if-match'],
    'PUT /me/picked-notes': ['baseNoteIds'],
    'POST /operation-requests/{id}/approve': ['seen'],
    'PATCH /admin/settings': ['base'],
    'PATCH /admin/settings/login': ['base'],
    'PATCH /admin/settings/mail': ['base'],
    'PATCH /admin/settings/sso': ['base'],
    'PATCH /admin/settings/semantic-search': ['base'],
    'PATCH /admin/settings/announcement': ['base'],
    'PATCH /admin/settings/site-guide': ['base'],
    'PATCH /admin/settings/usage-records': ['base'],
    'PATCH /admin/settings/mail-templates/{kind}': ['base'],
  };
  const operations = {
    確認した版や比較元を必ず送る操作: Object.keys(required),
    確認済みの状態や一覧を条件にできる操作: [
      'PUT /notes/{id}/status',
      'POST /me/tokens/{tokenId}/revert',
      'POST /admin/users/{id}/transfer-notes',
    ],
    確認後の変更が失われないか別途検査する操作: [
      'PUT /notes/{id}/co-editors/{handle}',
      'PATCH /me',
      'PATCH /admin/users/{id}',
      'POST /admin/users/{id}/disable',
      'POST /admin/users/{id}/revoke-access',
      'POST /admin/webhooks/{id}/rotate-secret',
    ],
    現在の対象に対する許可や解除: [
      // 案の中身は出したあとに変わらず、一度閉じた案は別の形で閉じ直せない
      'POST /notes/{id}/edit-suggestions/{suggestionId}/close',
      'POST /notes/{id}/edit-suggestions/{suggestionId}/withdraw',
      'POST /notes/{id}/reader-suggestions/{suggestionId}/withdraw',
      // 依頼は一度だけ終わる。もう終わっていれば変えずに、その終わり方を返す
      'POST /notes/{id}/reviews/{reviewId}/cancel',
      // 原稿は頼んだあとに変わらないので、依頼の ID が、読んだ版も表す。取り消した依頼は、もう進まない
      'POST /notes/{id}/peer-reviews/{reviewId}/cancel',
      'POST /peer-reviews/{reviewId}/confirm',
      'POST /peer-reviews/{reviewId}/suggestions/{suggestionId}/withdraw',
      'DELETE /notes/{id}/readers/{handle}',
      'DELETE /notes/{id}/co-editors/{handle}',
      'PUT /notes/{id}/accepts-comments',
      'PUT /notes/{id}/relations/{relationId}/hidden',
      'DELETE /notes/{id}/relations/{relationId}/hidden',
      'DELETE /me/tokens/{tokenId}',
      'POST /operation-requests/{id}/cancel',
      'POST /admin/users/{id}/approve',
      'POST /admin/users/{id}/reject',
      'POST /admin/users/{id}/enable',
      'DELETE /admin/webhooks/{id}',
    ],
    本人の選択を反映する操作: [
      'PUT /notes/{id}/like',
      'DELETE /notes/{id}/like',
      'PUT /notes/{id}/bookmark',
      'DELETE /notes/{id}/bookmark',
      'PATCH /notes/{id}/task-marks',
      'PUT /notes/{id}/mute',
      'DELETE /notes/{id}/mute',
      'PUT /notes/{id}/pin',
      'DELETE /notes/{id}/pin',
      'PUT /comments/{id}/like',
      'DELETE /comments/{id}/like',
      'PUT /tags/{tag}/follow',
      'DELETE /tags/{tag}/follow',
      'PUT /tags/{tag}/mute',
      'DELETE /tags/{tag}/mute',
      'PUT /users/{handle}/follow',
      'DELETE /users/{handle}/follow',
      'PUT /users/{handle}/mute',
      'DELETE /users/{handle}/mute',
    ],
    新規作成とアップロード: [
      'POST /notes',
      'POST /notes/{id}/duplicate',
      'POST /notes/{id}/comments',
      // 変わらない原稿への案なので、読んだ版は依頼の ID で決まる
      'POST /peer-reviews/{reviewId}/suggestions',
      'POST /attachments',
      'POST /attachments/upload-urls',
      'POST /download-urls',
      'POST /attachments/uploads/{secret}',
      'POST /books',
      'POST /me/tokens',
      'POST /operation-requests',
      'POST /admin/webhooks',
    ],
    閲覧記録や既読の更新: [
      'POST /notes/{id}/views',
      // 片付けるのは、送った時刻までに公開したノートだけ。戻すのは、自分のその 1 回の分だけ
      'PUT /me/read-batches/{batchId}',
      'DELETE /me/read-batches/{batchId}',
      'POST /notifications/seen',
      'POST /notifications/read',
      'POST /usage-events',
      'POST /admin/notes/{id}/read',
    ],
    ログインとログアウト: [
      'POST /auth/code',
      'POST /auth/login',
      'POST /auth/login-link',
      'POST /auth/logout',
    ],
    再試行と接続の確認: [
      'POST /admin/settings/mail/test',
      'POST /admin/settings/sso/check',
      'POST /admin/settings/semantic-search/check',
      'POST /admin/deliveries/{id}/retry',
      'POST /admin/semantic-index/notes/{id}/retry',
      'POST /admin/webhooks/{id}/retry',
    ],
    照会と書き出し: [
      'POST /notes/title-candidates',
      'POST /preview',
      'POST /users/match',
      'POST /users/names',
      'POST /me/notes.zip',
      'POST /admin/settings/mail-templates/{kind}/preview',
    ],
  };
  const writes = endpoints.filter(({ method }) => method !== 'GET');
  // 一覧と検査を一緒に消した場合も見逃さないように、操作の分類と突き合わせる。
  it('確認を伴う操作には、確認後の変更を検査するAPIテストがある', () => {
    const checked = [
      ...operations.確認した版や比較元を必ず送る操作,
      ...operations.確認済みの状態や一覧を条件にできる操作,
      ...operations.確認後の変更が失われないか別途検査する操作,
    ];
    expect(Object.keys(confirmationTests).toSorted()).toEqual(checked.toSorted());
  });

  it('確認条件を判断していない操作や二重に分類した操作を残さない', () => {
    expect(Object.values(operations).flat().toSorted()).toEqual(
      writes.map(({ name }) => name).toSorted(),
    );
  });

  it('ゴミ箱へ移すときの二つの版と、完全に消すときの世代を取り違えない', () => {
    const accepts = (path: string, tag: string) => {
      const operation = writes.find((item) => item.name === `DELETE ${path}`)?.operation;
      const header = operation?.parameters?.find((p) => p.name === 'if-match');
      if (!header) throw new Error(path);
      return z.fromJSONSchema(header.schema).safeParse(tag).success;
    };
    expect(accepts('/notes/{id}', `"3:2:${'0'.repeat(64)}"`)).toBe(true);
    expect(accepts('/notes/{id}', '"3:2"')).toBe(false);
    expect(accepts('/notes/{id}', '"3"')).toBe(false);
    expect(accepts('/trash/{id}', '"3"')).toBe(true);
    expect(accepts('/trash/{id}', '"3:2"')).toBe(false);
  });

  for (const [name, fields] of Object.entries(required)) {
    it(`${name} は確認した値を省略できない`, () => {
      const operation = writes.find((item) => item.name === name)?.operation;
      const body = operation?.requestBody?.content['application/json']?.schema;
      for (const field of fields) {
        if (field === 'if-match') {
          expect(operation?.parameters).toContainEqual(
            expect.objectContaining({ name: field, in: 'header', required: true }),
          );
          expect(operation?.responses).toHaveProperty('428');
        } else expect(body?.required).toContain(field);
      }
      if (name !== 'PUT /notes/{id}/bookmark/review')
        expect(operation?.responses).toHaveProperty('409');
    });
  }
});
