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
import {
  AVATAR_MAX_BYTES,
  OPERATION_REQUEST_INPUT_MAX_KIB,
  OPERATION_REQUESTS_PER_TOKEN,
  requestableOperation,
} from '@knowledge/contract';
import {
  type DomainEvent,
  type LoginEnv,
  type MailConnection,
  OPERATION_REQUEST_KEPT_MS,
  type UserRole,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { documented } from './openapi.js';
import { trashDraft } from './testing.js';

const now = new Date('2026-12-31T10:00:00+09:00');
const SESSION_COOKIE = '__Host-knowledge-session';

/** now から ms 進めた時刻 */
const after = (ms: number) => new Date(now.getTime() + ms);
const DAY_MS = 86_400_000;

/** メモリーに持つ依存で API を組み立てる */
function setup() {
  const users = new MemoryUserRepository();
  const sessions = new MemorySessionRepository(users);
  /** いまの時刻。期限切れや最終利用を確かめるテストが進める */
  const clock = { current: now, now: () => clock.current };
  const notes = new MemoryNoteRepository(users);
  const tokens = new MemoryApiTokenRepository(users);
  const operationRequests = new MemoryOperationRequestRepository(tokens);
  const scan = {
    /** 時間の上限までに調べ終わったか */
    complete: true,
    /** 本文に「鍵」があれば、秘密情報らしい文字列が見つかったことにする */
    scan: async (text: string) => ({
      findings: text.includes('鍵')
        ? [{ ruleId: 'key', description: 'API キー', line: 1, excerpt: 'ab****' }]
        : [],
      complete: scan.complete,
    }),
  };
  const loginEnv: LoginEnv = {};
  const mailServer = memoryMailServer();
  const ssoServer = memorySsoServer();
  const model = { name: 'test', revision: '1', dimensions: 1 };
  const semantic = memorySemanticSearch({
    embedder: { model, embed: async (inputs) => inputs.map(() => [1]) },
  });
  /** Webhook の送り先と、送信を許していないホスト */
  const webhooks = new MemoryWebhookRepository(users);
  const blockedHosts = new Set<string>();
  const events: DomainEvent[] = [];
  const outbox = new MemoryEventOutbox(events, clock);
  const suggestions = new MemorySuggestionRepository(users, notes);
  const app = createApp({
    notes,
    attachments: new MemoryAttachmentRepository([], users.storageCleanups),
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    search: new MemorySearchIndex(users),
    outbox,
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
    reviews: new MemoryReviewRepository(users, notes, suggestions),
    notifications: new MemoryNotificationRepository(),
    views: new MemoryNoteViewRepository(),
    usage: new MemoryUsageEventRepository(),
    usageStats: new MemoryUsageStatsRepository(),
    tokens,
    operationRequests,
    loginCodes: new MemoryLoginCodeRepository(),
    mailer: new MemoryMailer(),
    mailServer,
    ...semantic,
    outbound: { allows: (url) => !blockedHosts.has(new URL(url).hostname) },
    ssoServer,
    users,
    auditLogs: new MemoryAuditLogRepository(users),
    webhooks,
    siteSettings: new MemorySiteSettingsRepository(users),
    adminEmails: new Set<string>(),
    settingGroups: new MemorySettingGroupRepository(users),
    loginEnv,
    sessions,
    loginAttempts: new MemoryLoginAttemptRepository(),
    ids: uuidV7Ids,
    clock,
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
    secrets: scan,
  });

  const call = (method: string, path: string, auth: string, body?: unknown, version?: number) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: {
        ...(auth.startsWith(SESSION_COOKIE) ? { cookie: auth } : { authorization: auth }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(version === undefined ? {} : { 'if-match': `"${version}"` }),
        'sec-fetch-site': 'same-origin',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const ok = async (sent: Response | Promise<Response>) => {
    const res = await sent;
    if (res.status >= 300) throw new Error(`${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  };
  const refused = async (sent: Response | Promise<Response>) => {
    const res = await sent;
    return [res.status, ((await res.json()) as { code: string }).code];
  };
  const signIn = async (userId: string, confirmedAt: Date | null = clock.now()) => {
    const secret = await sessions.create({ userId, expiresAt: after(DAY_MS), confirmedAt });
    return `${SESSION_COOKIE}=${secret}`;
  };
  /** 画面にログインしていて、書き込めるトークン（名前は「エージェント」）で AI をつないでいる人 */
  const user = async (handle: string, role: UserRole = 'member') => {
    const userId = users.insert({ handle, role });
    const secret = `secret-${handle}`;
    const scopes = ['notes:write'];
    const token = {
      secret,
      userId,
      scopes,
      expiresAt: null,
      revokedAt: null,
      name: 'エージェント',
    };
    const tokenId = tokens.insert(token);
    return { userId, cookie: await signIn(userId), ai: `Bearer ${secret}`, tokenId };
  };
  const ask = (auth: string, operation: string, input?: unknown) =>
    call('POST', '/operation-requests', auth, { operation, input });
  const review = (cookie: string, id: string) =>
    ok(call('GET', `/operation-requests/${id}/review`, cookie));
  /** 対象を確かめてから実行する */
  const approve = async (cookie: string, id: string, seen?: string, secretInput?: string) =>
    call('POST', `/operation-requests/${id}/approve`, cookie, {
      seen: seen ?? (await review(cookie, id)).seen ?? '',
      secretInput,
    });
  const read = (auth: string, id: string) => ok(call('GET', `/operation-requests/${id}`, auth));
  return {
    app,
    users,
    tokens,
    operationRequests,
    clock,
    scan,
    loginEnv,
    mailServer,
    ssoServer,
    embedding: semantic.embeddingServer.connector,
    semanticIndex: semantic.semanticIndex,
    events,
    outbox,
    webhooks,
    blockedHosts,
    call,
    ok,
    refused,
    signIn,
    user,
    ask,
    review,
    approve,
    read,
  };
}

type Setup = ReturnType<typeof setup>;
type Person = Awaited<ReturnType<Setup['user']>>;

/** alice のノートを作り、下書きを返す */
const createNote = (s: Setup, { ai }: Person, title: string) =>
  s.ok(s.call('POST', '/notes', ai, { title, markdown: '本文' }));

/** ノートを公開して ID を返す */
const publishNote = async (s: Setup, person: Person, title: string) => {
  const { id, version } = await createNote(s, person, title);
  const seen = { visibility: 'public', publishedRevision: null };
  await s.ok(s.call('POST', `/notes/${id}/publish`, person.ai, seen, version));
  return id as string;
};

/** ゴミ箱に移したノートと、確認した世代 */
const trashNote = async (s: Setup, person: Person, title: string) => {
  const { id } = await createNote(s, person, title);
  await trashDraft(s.app, id, { authorization: person.ai });
  const { notes } = await s.ok(s.call('GET', '/trash', person.ai));
  const { trashGeneration } = notes.find((note: { id: string }) => note.id === id);
  return { params: { id }, headers: { 'if-match': `"${trashGeneration}"` } };
};

/** 1 ピクセルの PNG */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** トークンでファイルを上げる */
const upload = async (s: Setup, { ai }: Person, name: string, bytes: Uint8Array<ArrayBuffer>) => {
  const body = new FormData();
  body.append('file', new File([bytes], name));
  return s.ok(
    s.app.request('/api/v1/attachments', { method: 'POST', headers: { authorization: ai }, body }),
  );
};

/** 秘密情報らしい文字列のある、まだ公開していないノート。secrets は、それを本人に見せる形 */
const secretNote = async (s: Setup, { ai }: Person, title = '手順') => {
  const draft = await s.ok(s.call('POST', '/notes', ai, { title, markdown: '鍵 abcd' }));
  const secrets = {
    findings: [
      {
        ruleId: 'key',
        description: 'API キー',
        line: 1,
        excerpt: 'ab****',
        place: 'body',
        revision: null,
      },
    ],
    complete: true,
    past: false,
  };
  return { ...draft, secrets } as { id: string; version: number; secrets: typeof secrets };
};

/** 秘密情報らしい文字列のある、本人が非公開で公開（確定）したノート */
const closedNote = async (s: Setup, person: Person) => {
  const { id, version, secrets } = await secretNote(s, person);
  const access = { visibility: 'private', publishedRevision: null };
  await s.ok(s.call('PUT', `/notes/${id}/visibility`, person.cookie, access));
  const body = { ...access, confirmSecrets: true };
  await s.ok(s.call('POST', `/notes/${id}/publish`, person.cookie, body, version));
  return { id, secrets };
};

/** 対象として見せる bob と、いまの状態 */
const bobIn = (state: 'active' | 'disabled' | 'pending') => [
  { field: 'user', value: 'bob', detail: '@bob · bob@example.com' },
  { field: 'userState', value: state, detail: null },
];

/** bob の状態を変える操作 */
const userCase = (
  s: Setup,
  before: { disabled?: boolean; pending?: boolean },
  changed: Record<string, unknown>,
  input: Record<string, unknown> = {},
) => {
  const id = s.users.insert({ handle: 'bob', ...before });
  return {
    input: { id, ...input },
    target: bobIn(before.disabled ? 'disabled' : before.pending ? 'pending' : 'active'),
    result: expect.objectContaining({ id, ...changed }),
  };
};

/** 無効にした bob が残した公開ノートと、引き継ぐ carol。reader はノートを読めるトークン */
const leftNote = async (s: Setup, more: string[] = []) => {
  const bob = await s.user('bob');
  const carol = await s.user('carol');
  const noteId = await publishNote(s, bob, '残したノート');
  for (const title of more) await publishNote(s, bob, title);
  const admin = await s.user('root', 'admin');
  await s.ok(s.call('POST', `/admin/users/${bob.userId}/disable`, admin.cookie));
  return { from: { userId: bob.userId, reader: carol.ai }, noteId, admin: admin.cookie };
};

/** その操作を依頼できる人の役割。契約の認証の決まりから読む */
const roleFor = (operation: string): UserRole => {
  const procedure = operation
    .split('.')
    .reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], documented) as {
    '~orpc': { meta: { auth: { kind: string } } };
  };
  return procedure['~orpc'].meta.auth.kind === 'admin' ? 'admin' : 'member';
};

const MAIL = {
  host: 'mail.example.com',
  port: 587,
  security: 'starttls',
  username: 'user',
  fromAddress: 'knowledge@example.com',
  fromName: 'Knowledge',
};
const NO_MAIL = { ...MAIL, host: '', username: '', fromAddress: '', fromName: '' };
const SSO = { issuer: 'https://idp.example.com', clientId: 'knowledge', trustEmail: true };
const NO_SSO = { issuer: '', clientId: '', trustEmail: false };
const SEMANTIC = { url: 'http://tei.example.com', model: 'm', revision: 'r', minSimilarity: 0.5 };

/** 設定を next に変える操作。current はいまの設定（省けば、変える前の値を読んで使う） */
const settingsCase = async (s: Setup, { cookie }: Person, path: string, next: object) => {
  const now = await s.ok(s.call('GET', `/admin/settings${path}`, cookie));
  const base = Object.fromEntries(Object.keys(next).map((key) => [key, now[key]]));
  return {
    input: { ...next, base },
    current: base,
    result: expect.objectContaining(next),
    after: async () => {
      expect(await s.ok(s.call('GET', `/admin/settings${path}`, cookie))).toMatchObject(next);
    },
  };
};

/** イベントの配信が 10 回失敗して、自動ではやり直さなくなった（隔離）ときの ID。times を減らすと、まだ自動でやり直す */
const failedEvent = async (s: Setup, event: DomainEvent, times = 10) => {
  s.events.push(event);
  let id = '';
  let at: Date | null = now;
  for (let i = 0; i < times && at !== null; i++) {
    const { failed } = await s.outbox.deliver(10, at, async () => {
      throw new Error('失敗');
    });
    id = failed[0]?.id ?? '';
    at = failed[0]?.nextAttemptAt ?? null;
  }
  return id;
};

/** 意味検索を設定する */
const useSemanticSearch = async (s: Setup, alice: Person) => {
  const { input } = await settingsCase(s, alice, '/semantic-search', SEMANTIC);
  await s.ok(s.call('PATCH', '/admin/settings/semantic-search', alice.cookie, input));
};

/** 意味検索の索引に入れるのを失敗したノート */
const failedEmbedding = async (s: Setup, noteId: string, nextAttemptAt: Date | null = null) => {
  await s.semanticIndex.reserve(noteId, now);
  const [reservation] = await s.semanticIndex.pending(1, now);
  if (reservation === undefined) throw new Error('予約がない');
  const failure = { attempts: 10, reason: 'TypeError', nextAttemptAt };
  await s.semanticIndex.fail(reservation, failure, now);
};

const HOOK = 'https://hooks.example.com/knowledge';
const WEBHOOK_SECRET = expect.stringMatching(/^whsec_/);

/** Webhook の送り先を足す。failed なら、送るのに失敗して次の送信を待っている */
const addWebhook = async (s: Setup, { cookie }: Person, { failed = false } = {}) => {
  const { webhook, secret } = await s.ok(s.call('POST', '/admin/webhooks', cookie, { url: HOOK }));
  const { id } = webhook;
  const failure = { attempts: 1, reason: 'HTTP_500', nextAttemptAt: after(DAY_MS) } as const;
  if (failed) await s.webhooks.recordFailed(id, 1, failure);
  return {
    id: id as string,
    secret: secret as string,
    target: [
      { field: 'webhook', value: HOOK, detail: null },
      { field: 'webhookAdded', value: webhook.createdAt, detail: null },
      { field: 'lastDelivered', value: null, detail: null },
    ],
  };
};
const webhooksOf = async (s: Setup, { cookie }: Person) =>
  (await s.ok(s.call('GET', '/admin/webhooks', cookie))).webhooks;

/** やり直しの結果。乗せただけで、成功したとは伝えない */
const accepted = (operation: string) => ({
  accepted: true,
  note: expect.stringMatching(new RegExp(`まだ.*${operation.replaceAll('.', '\\.')}`)),
});

/** 依頼できる操作ごとの、入力の作り方と、本人に見せる対象、実行したあとに確かめること */
const CASES: Record<
  string,
  (
    s: Setup,
    alice: Person,
  ) => Promise<{
    input?: unknown;
    target?: unknown[];
    current?: unknown;
    diffs?: unknown;
    secrets?: unknown;
    /** 画面で入力を求める秘密の値 */
    secretInput?: unknown;
    /** 画面で入力した秘密の値 */
    typed?: string;
    result?: unknown;
    secret?: unknown;
    after?: () => Promise<void>;
  }>
> = {
  'admin.announcement.get': async () => ({ result: { message: '' } }),
  'admin.announcement.update': async (s, alice) =>
    settingsCase(s, alice, '/announcement', { message: '停止します' }),
  'admin.attachments.usage': async (s, alice) => {
    await upload(s, alice, '図.png', PNG);
    return {
      result: expect.objectContaining({
        files: 1,
      }),
    };
  },
  'admin.auditLogs': async (s, alice) => {
    const bob = await s.user('bob');
    await s.ok(s.call('POST', `/admin/users/${bob.userId}/disable`, alice.cookie));
    return {
      input: { action: 'user.disabled', limit: 1 },
      result: { logs: [expect.objectContaining({ targetId: bob.userId })], nextCursor: null },
    };
  },
  'admin.deliveries.get': async (s) => {
    const id = await failedEvent(s, { type: 'note.trashed', noteId: 'n-1' });
    return {
      result: expect.objectContaining({
        quarantined: 1,
        failed: [expect.objectContaining({ id })],
      }),
    };
  },
  'admin.deliveries.retry': async (s) => {
    const noteId = await publishNote(s, await s.user('bob'), '手順');
    return {
      input: { id: await failedEvent(s, { type: 'note.trashed', noteId }) },
      target: [
        { field: 'event', value: 'note.trashed', detail: null },
        { field: 'note', value: '手順', detail: noteId, page: `/admin/notes/${noteId}` },
      ],
      result: accepted('admin.deliveries.get'),
      after: async () => {
        expect(await s.outbox.status(10)).toMatchObject({ pending: 1, quarantined: 0 });
      },
    };
  },
  'admin.loginSettings.get': async () => ({
    result: { emailDomains: [], requireApproval: false, emailGuide: '', managedByEnv: [] },
  }),
  'admin.loginSettings.update': async (s, alice) =>
    settingsCase(s, alice, '/login', {
      emailDomains: ['example.com'],
      requireApproval: true,
      emailGuide: '',
    }),
  'admin.mailSettings.get': async () => ({
    result: { ...NO_MAIL, hasPassword: false, managedByEnv: false },
  }),
  'admin.mailSettings.test': async (s) => ({
    input: { settings: MAIL },
    target: [{ field: 'mailTo', value: 'alice@example.com', detail: null }],
    secretInput: { name: 'password', required: true },
    typed: 'himitsu',
    result: { to: 'alice@example.com', failure: null },
    after: async () => {
      expect(s.mailServer.sender.sent.map(({ connection }) => connection.url)).toEqual([
        expect.stringContaining('user:himitsu@mail.example.com'),
      ]);
    },
  }),
  'admin.mailSettings.update': async (s, alice) => ({
    ...(await settingsCase(s, alice, '/mail', MAIL)),
    secretInput: { name: 'password', required: true },
    typed: 'himitsu',
    result: { ...MAIL, hasPassword: true, managedByEnv: false },
  }),
  'admin.mailTemplates.list': async () => ({
    result: { templates: expect.arrayContaining([expect.objectContaining({ kind: 'weekly' })]) },
  }),
  'admin.mailTemplates.preview': async () => {
    const text = { subject: '確認', text: '{{code}} です' };
    return {
      input: { kind: 'login_code', ja: text, en: text },
      result: expect.objectContaining({
        ja: { subject: '確認', text: expect.stringMatching(/^\d+ です/) },
      }),
    };
  },
  'admin.mailTemplates.update': async (s, { cookie }) => {
    const { templates } = await s.ok(s.call('GET', '/admin/settings/mail-templates', cookie));
    const { ja, en } = templates.find(({ kind }: { kind: string }) => kind === 'approved');
    const next = { ja: { ...ja, subject: '承認しました' }, en };
    return {
      input: { kind: 'approved', ...next, base: { ja, en } },
      current: { ja: { subject: ja.subject }, en: { subject: en.subject } },
      diffs: {
        'ja.text': ja.text.split('\n').map((text: string) => ({ op: 'equal', text })),
        'en.text': en.text.split('\n').map((text: string) => ({ op: 'equal', text })),
      },
      result: expect.objectContaining({ kind: 'approved', customized: true, ...next }),
    };
  },
  'admin.notes.get': async (s, alice) => {
    const { id } = await closedNote(s, await s.user('bob'));
    return {
      input: { id },
      target: [
        // 題も、監査ログに残すまで見せない
        { field: 'note', value: '#1', detail: id },
        { field: 'noteOwner', value: 'bob', detail: '@bob' },
      ],
      result: expect.objectContaining({ id, title: '手順', markdown: '鍵 abcd' }),
      after: async () => {
        const { logs } = await s.ok(s.call('GET', '/admin/audit-logs', alice.cookie));
        expect(logs).toEqual([
          expect.objectContaining({ action: 'note.read_by_admin', targetId: id }),
        ]);
      },
    };
  },
  'admin.semanticIndex.get': async () => ({ result: { configured: false } }),
  'admin.semanticIndex.retry': async (s, alice) => {
    await useSemanticSearch(s, alice);
    // 題は、監査ログに残すまで見せない
    const { id } = await closedNote(s, await s.user('bob'));
    await failedEmbedding(s, id);
    return {
      input: { id },
      target: [{ field: 'note', value: '#1', detail: id, page: `/admin/notes/${id}` }],
      result: accepted('admin.semanticIndex.get'),
      after: async () => {
        expect(await s.semanticIndex.pending(10, now)).toMatchObject([{ noteId: id }]);
      },
    };
  },
  'admin.semanticSearchSettings.check': async (s) => ({
    input: { settings: SEMANTIC },
    result: { failure: null },
    after: async () => {
      expect(s.embedding.checked).toMatchObject([{ url: SEMANTIC.url }]);
    },
  }),
  'admin.semanticSearchSettings.get': async () => ({
    result: expect.objectContaining({ url: '', managedByEnv: false }),
  }),
  'admin.semanticSearchSettings.update': async (s, alice) =>
    settingsCase(s, alice, '/semantic-search', SEMANTIC),
  'admin.settings.get': async () => ({
    result: expect.objectContaining({ defaultEditorMode: 'live' }),
  }),
  'admin.settings.update': async (s, alice) =>
    settingsCase(s, alice, '', {
      defaultEditorMode: 'source',
      searchParaphrases: [['先頭の0', '先頭ゼロ']],
      fileMaxMib: 20,
      uploadQuotaGib: 5,
      showProfileEmail: false,
      linkCards: true,
    }),
  'admin.siteGuide.get': async () => ({
    result: expect.objectContaining({ ja: expect.any(String), en: expect.any(String) }),
  }),
  'admin.siteGuide.update': async (s, alice) => {
    const { ja, en } = await s.ok(s.call('GET', '/admin/settings/site-guide', alice.cookie));
    const note = await publishNote(s, alice, '最初に読むノート');
    const startHere = { kind: 'note', id: note };
    const lines = (op: string, text: string) =>
      text.split('\n').map((line) => ({ op, text: line }));
    return {
      ...(await settingsCase(s, alice, '/site-guide', {
        ja: `${ja}\n追記`,
        en: '# Purpose',
        startHere,
      })),
      target: [
        {
          field: 'startHere',
          value: '最初に読むノート',
          detail: note,
          page: `/notes/${note}`,
        },
      ],
      current: undefined,
      diffs: {
        ja: [...lines('equal', ja), ...lines('insert', '追記')],
        en: [...lines('delete', en), ...lines('insert', '# Purpose')],
      },
    };
  },
  'admin.ssoSettings.check': async (s) => ({
    input: { settings: SSO },
    secretInput: { name: 'clientSecret', required: true },
    typed: 'himitsu',
    result: { failure: null },
    after: async () => {
      expect(s.ssoServer.connector.connected).toMatchObject([{ clientSecret: 'himitsu' }]);
    },
  }),
  'admin.ssoSettings.get': async () => ({
    result: expect.objectContaining({ ...NO_SSO, hasSecret: false }),
  }),
  'admin.ssoSettings.update': async (s, alice) => ({
    ...(await settingsCase(s, alice, '/sso', SSO)),
    secretInput: { name: 'clientSecret', required: true },
    typed: 'himitsu',
  }),
  'admin.usageRecords.get': async () => ({
    result: { keepSearchWords: true, retentionDays: null },
  }),
  'admin.usageRecords.update': async (s, alice) =>
    settingsCase(s, alice, '/usage-records', { keepSearchWords: false, retentionDays: 90 }),
  'admin.users.approve': async (s) => userCase(s, { pending: true }, { pending: false }),
  'admin.users.disable': async (s) => userCase(s, {}, { disabled: true }),
  'admin.users.enable': async (s) => userCase(s, { disabled: true }, { disabled: false }),
  'admin.users.list': async (s) => {
    s.users.insert({ handle: 'bob', disabled: true });
    return {
      input: { filter: 'disabled' },
      result: { users: [expect.objectContaining({ handle: 'bob' })], nextCursor: null },
    };
  },
  'admin.users.reject': async (s) =>
    userCase(s, { pending: true }, { disabled: true, pending: false }),
  'admin.users.revokeAccess': async (s) => {
    const { ai, userId } = await s.user('bob');
    return {
      input: { id: userId },
      target: bobIn('active'),
      result: expect.objectContaining({ id: userId }),
      after: async () => {
        expect(await s.refused(s.call('GET', '/me', ai))).toEqual([401, 'UNAUTHORIZED']);
      },
    };
  },
  'admin.users.transferNotes': async (s) => {
    const { from, noteId } = await leftNote(s);
    return {
      input: { id: from.userId, to: 'carol' },
      target: [
        ...bobIn('disabled'),
        { field: 'newOwner', value: 'carol', detail: '@carol · carol@example.com' },
        { field: 'transferredNote', value: '残したノート', detail: '#1' },
      ],
      result: { count: 1, books: 0 },
      after: async () => {
        const note = await s.ok(s.call('GET', `/notes/${noteId}`, from.reader));
        expect(note.author.handle).toBe('carol');
      },
    };
  },
  'admin.users.transferPreview': async (s) => {
    const { from } = await leftNote(s);
    return {
      input: { id: from.userId },
      target: bobIn('disabled'),
      result: expect.objectContaining({ count: 1, changed: 0, books: 0 }),
    };
  },
  'admin.users.update': async (s) => ({
    ...userCase(s, {}, { role: 'admin' }, { role: 'admin' }),
    current: { role: 'member' },
  }),
  'admin.version': async () => ({ result: expect.objectContaining({ version: 'dev' }) }),
  'admin.webhooks.create': async (s, alice) => ({
    input: { url: HOOK },
    target: [{ field: 'webhook', value: HOOK, detail: null }],
    result: { webhook: expect.objectContaining({ url: HOOK }) },
    secret: WEBHOOK_SECRET,
    after: async () => {
      expect(await webhooksOf(s, alice)).toMatchObject([{ url: HOOK }]);
    },
  }),
  'admin.webhooks.delete': async (s, alice) => {
    const { id, target } = await addWebhook(s, alice);
    return {
      input: { id },
      target,
      result: null,
      after: async () => expect(await webhooksOf(s, alice)).toEqual([]),
    };
  },
  'admin.webhooks.list': async (s, alice) => {
    const { id } = await addWebhook(s, alice);
    return { result: { webhooks: [expect.objectContaining({ id, url: HOOK })] } };
  },
  'admin.webhooks.retry': async (s, alice) => {
    const { id, target } = await addWebhook(s, alice, { failed: true });
    return {
      input: { id },
      target,
      result: accepted('admin.webhooks.list'),
      after: async () => {
        expect(await s.webhooks.listDue(2, s.clock.now())).toMatchObject([{ id }]);
      },
    };
  },
  'admin.webhooks.rotateSecret': async (s, alice) => {
    const { id, target, secret } = await addWebhook(s, alice);
    return {
      input: { id },
      target,
      // URL には合言葉が入ることがあり、依頼した側は ID しか知らないので、渡さない
      result: { previousUntil: expect.any(String) },
      secret: WEBHOOK_SECRET,
      after: async () => {
        const [due] = await s.webhooks.listDue(1, s.clock.now());
        // 交換した新しい値で署名し、前の値もしばらく使える
        expect(due?.secrets).toEqual([expect.not.stringContaining(secret), secret]);
      },
    };
  },
  announcement: async () => ({ result: { announcement: null } }),
  'auth.logout': async (s, { cookie }) => ({
    result: null,
    after: async () => {
      expect(await s.refused(s.call('GET', '/me', cookie))).toEqual([401, 'UNAUTHORIZED']);
    },
  }),
  'me.avatar.delete': async () => ({ input: { headers: { 'if-match': '"none"' } }, result: null }),
  'me.avatar.set': async (s, alice) => {
    const { id, url } = await upload(s, alice, '顔 写真.png', PNG);
    return {
      input: { headers: { 'if-match': '"none"' }, attachmentId: id },
      target: [{ field: 'newAvatar', value: '顔 写真.png', detail: null, image: url }],
      result: null,
      after: async () => {
        const headers = { cookie: await s.signIn(alice.userId) };
        const image = await s.app.request(`/avatars/${alice.userId}`, { headers });
        expect([image.status, image.headers.get('content-type')]).toEqual([200, 'image/png']);
      },
    };
  },
  'me.exportZip': async (s, alice) => {
    const { id, version } = await createNote(s, alice, '書き出す');
    return {
      input: { mode: 'selected', id: [id], version: [String(version)] },
      target: [{ field: 'note', value: '書き出す', detail: id }],
      result: { path: expect.stringMatching(/^\/api\/v1\/operation-requests\/[^/]+\/file$/) },
    };
  },
  'me.pickNotes': async (s, alice) => {
    const noteId = await publishNote(s, alice, '手順');
    return {
      input: { baseNoteIds: [], noteIds: [noteId] },
      target: [
        { field: 'currentPickedNote', value: null, detail: null },
        { field: 'pickedNote', value: '手順', detail: noteId },
      ],
      result: { pickedNotes: [expect.objectContaining({ id: noteId })] },
    };
  },
  'me.tokens.create': async () => ({
    input: { name: '新しい', scopes: ['notes:read'], expiresInDays: 30 },
    result: expect.objectContaining({ name: '新しい', scopes: ['notes:read'] }),
    secret: expect.any(String),
  }),
  'me.tokens.list': async (_, { tokenId }) => ({
    result: { tokens: [expect.objectContaining({ id: tokenId })], revoked: [] },
  }),
  'me.tokens.revoke': async (s, { tokenId, ai }) => ({
    input: { tokenId },
    target: [{ field: 'token', value: 'エージェント', detail: tokenId }],
    result: null,
    after: async () => {
      expect(await s.refused(s.call('GET', '/me', ai))).toEqual([401, 'UNAUTHORIZED']);
    },
  }),
  'me.tokens.writes': async (s, alice) => {
    const { id } = await createNote(s, alice, '書いた');
    return {
      input: { tokenId: alice.tokenId },
      target: [{ field: 'token', value: 'エージェント', detail: alice.tokenId }],
      result: { tokenName: 'エージェント', notes: [expect.objectContaining({ id })] },
    };
  },
  'me.tokens.revert': async (s, alice) => {
    const { id } = await createNote(s, alice, '戻す');
    await createNote(s, alice, '残す');
    return {
      input: { tokenId: alice.tokenId, since: null, selected: [{ id, revision: 1 }] },
      target: [
        { field: 'token', value: 'エージェント', detail: alice.tokenId },
        { field: 'trashedNote', value: '戻す', detail: expect.stringContaining(`本文 · ${id}`) },
      ],
      result: { notes: [expect.objectContaining({ id, action: 'trash' })] },
    };
  },
  'me.update': async () => ({
    input: {
      displayName: 'アリス',
      baseDisplayName: 'alice',
      introduction: { affiliation: '開発', bio: '', interests: ['API'] },
      baseIntroduction: { affiliation: '', bio: '', interests: [] },
      locale: 'en',
      notificationMails: { like: false },
    },
    current: {
      displayName: 'alice',
      introduction: { affiliation: '', bio: '', interests: [] },
      locale: null,
      notificationMails: { like: true },
    },
    result: expect.objectContaining({ displayName: 'アリス', locale: 'en' }),
  }),
  'notes.addReader': async (s, alice) => {
    const bob = await s.user('bob');
    const { id, secrets } = await closedNote(s, alice);
    const access = { visibility: 'restricted', readers: [], publishedRevision: 1 };
    await s.ok(s.call('PUT', `/notes/${id}/visibility`, alice.cookie, access));
    return {
      input: { id, handle: 'bob', publishedRevision: 1 },
      target: [
        { field: 'note', value: '手順', detail: id, page: `/notes/${id}/revisions/1` },
        { field: 'reader', value: 'bob', detail: '@bob' },
      ],
      secrets,
      result: expect.objectContaining({ readers: [expect.objectContaining({ handle: 'bob' })] }),
      after: async () => {
        await s.ok(s.call('GET', `/notes/${id}`, bob.ai));
      },
    };
  },
  'notes.changeVisibility': async (s, alice) => {
    const { id, secrets } = await closedNote(s, alice);
    return {
      input: { id, visibility: 'public', publishedRevision: 1 },
      target: [{ field: 'note', value: '手順', detail: id, page: `/notes/${id}/revisions/1` }],
      current: { visibility: 'private', readers: [] },
      secrets: { ...secrets, past: true },
      result: expect.objectContaining({ visibility: 'public' }),
    };
  },
  'notes.exportZip': async (s, alice) => {
    await publishNote(s, alice, '公開');
    return {
      result: { path: expect.stringMatching(/^\/api\/v1\/operation-requests\/[^/]+\/file$/) },
    };
  },
  'notes.publish': async (s, alice) => {
    const { id, version, secrets } = await secretNote(s, alice);
    return {
      input: {
        params: { id },
        headers: { 'if-match': `"${version}"` },
        body: { visibility: 'public', publishedRevision: null },
      },
      target: [{ field: 'note', value: '手順', detail: id, page: `/notes/${id}/edit` }],
      secrets,
      result: expect.objectContaining({ publishedRevision: 1 }),
    };
  },
  'notes.purge': async (s, alice) => ({
    input: await trashNote(s, alice, '消す'),
    target: [{ field: 'note', value: '消す', detail: expect.stringContaining('本文 · ') }],
    result: null,
    after: async () => {
      expect(await s.ok(s.call('GET', '/trash', alice.ai))).toEqual({ notes: [] });
    },
  }),
  'notes.takeOver': async (s, alice) => {
    const bob = await s.user('bob');
    const { id } = await createNote(s, alice, '共同');
    const { version } = await s.ok(s.call('PUT', `/notes/${id}/co-editors/bob`, alice.ai, {}));
    const body = { markdown: 'bob の分' };
    const { editing } = await s.ok(s.call('PATCH', `/notes/${id}`, bob.cookie, body, version));
    return {
      input: { params: { id }, body: { sessionGeneration: editing.generation } },
      target: [
        { field: 'note', value: '共同', detail: id },
        { field: 'editing', value: 'bob', detail: '@bob' },
      ],
      result: expect.objectContaining({
        editing: expect.objectContaining({ editor: expect.objectContaining({ handle: 'alice' }) }),
      }),
    };
  },
};

describe('トークンからの依頼（/operation-requests）', () => {
  it('依頼できる操作は、どれも下の試験で確かめる', () => {
    expect(Object.keys(CASES).toSorted()).toEqual(requestableOperation.options.toSorted());
  });

  describe.each(Object.entries(CASES))('%s', (operation, prepare) => {
    it('依頼しただけでは実行せず、本人が画面で実行すると、トークンが結果を受け取る', async () => {
      const s = setup();
      const alice = await s.user('alice', roleFor(operation));
      const prepared = await prepare(s, alice);
      const { input, target = [], current = null, secrets = null } = prepared;
      const { result, secret = null, secretInput = null, typed, diffs = null } = prepared;
      const asked = await s.ok(s.ask(alice.ai, operation, input));
      expect(asked).toEqual({
        id: expect.any(String),
        operation,
        tokenName: 'エージェント',
        state: 'pending',
        url: `https://knowledge.example.com/requests/${asked.id}`,
        createdAt: now.toISOString(),
        expiresAt: after(30 * 60_000).toISOString(),
        input: input ?? {},
        result: null,
        error: null,
      });
      const waiting = (who: string) => s.ok(s.call('GET', '/operation-requests', who));
      const { id, tokenName, expiresAt } = asked;
      // ノートの操作だけに、どのノートかを付ける。管理者が見られるだけのノートや、ユーザーの ID では付けない
      const about = operation.startsWith('notes.') && operation !== 'notes.exportZip';
      const note = about
        ? { number: expect.any(Number), title: (target[0] as { value: string }).value }
        : null;
      expect(await waiting(alice.cookie)).toEqual({
        requests: [{ id, operation, tokenName, expiresAt, note }],
      });
      const other = await s.user('dave', 'admin');
      expect(await waiting(other.cookie)).toEqual({ requests: [] });
      expect(await s.refused(s.call('GET', '/operation-requests', alice.ai))).toEqual([
        403,
        'FORBIDDEN',
      ]);
      expect(await s.review(alice.cookie, asked.id)).toEqual({
        target,
        current,
        next: current && input,
        diffs,
        secrets,
        secretInput,
        seen: expect.any(String),
        error: null,
      });
      const done = await s.ok(s.approve(alice.cookie, asked.id, undefined, typed));
      expect(done).toEqual({ request: { ...asked, state: 'succeeded', result }, secret });
      // 失効とログアウトのあとも、ログインし直した本人が結果を見分けられる
      const again = await s.signIn(alice.userId);
      expect(await s.read(again, asked.id)).toEqual(done.request);
      expect(await waiting(again)).toEqual({ requests: [] });
      if (operation !== 'me.tokens.revoke') {
        expect(await s.read(alice.ai, asked.id)).toEqual(done.request);
      }
      // 画面で入力した秘密の値は、依頼にも応答にも残さない
      if (typed)
        expect(
          JSON.stringify(await s.operationRequests.find(alice.userId, asked.id)),
        ).not.toContain(typed);
      await prepared.after?.();
    });

    it('ほかの人とトークンは実行できず、本人が取り消したら実行しない', async () => {
      const s = setup();
      const alice = await s.user('alice', roleFor(operation));
      const dave = await s.user('dave', 'admin');
      const { input } = await prepare(s, alice);
      const { id } = await s.ok(s.ask(alice.ai, operation, input));
      const { seen } = await s.review(alice.cookie, id);
      expect(await s.refused(s.approve(dave.cookie, id, seen))).toEqual([404, 'REQUEST_NOT_FOUND']);
      expect(await s.refused(s.approve(alice.ai, id, seen))).toEqual([403, 'FORBIDDEN']);
      expect(
        (await s.ok(s.call('POST', `/operation-requests/${id}/cancel`, alice.cookie))).state,
      ).toBe('cancelled');
      const done = await s.ok(s.approve(alice.cookie, id, seen));
      expect(done).toMatchObject({ request: { state: 'cancelled', result: null }, secret: null });
    });
  });

  describe.each(Object.entries(CASES).filter(([operation]) => roleFor(operation) === 'admin'))(
    '%s（管理者だけの操作）',
    (operation, prepare) => {
      it('管理者でない人は依頼できず、頼んだあとに管理者でなくなれば、対象も見せず実行もしない', async () => {
        const s = setup();
        const alice = await s.user('alice', 'admin');
        const erin = await s.user('erin');
        const { input } = await prepare(s, alice);
        expect(await s.refused(s.ask(erin.ai, operation, input))).toEqual([403, 'FORBIDDEN']);
        const { id } = await s.ok(s.ask(alice.ai, operation, input));
        const { seen } = await s.review(alice.cookie, id);
        const admin = await s.user('frank', 'admin');
        const role = { role: 'member' };
        const waiting = async () =>
          (await s.ok(s.call('GET', '/operation-requests', alice.cookie))).requests.map(
            (request: { id: string }) => request.id,
          );
        expect(await waiting()).toEqual([id]);
        await s.ok(s.call('PATCH', `/admin/users/${alice.userId}`, admin.cookie, role));
        expect(await waiting()).toEqual([]);
        expect(await s.review(alice.cookie, id)).toMatchObject({
          target: [],
          seen: null,
          error: { code: 'FORBIDDEN' },
        });
        expect(await s.refused(s.approve(alice.cookie, id, seen))).toEqual([
          409,
          'REQUEST_TARGET_CHANGED',
        ]);
        expect(await s.read(alice.ai, id)).toMatchObject({ state: 'pending', result: null });
      });

      it('実行したあとに管理者でなくなれば、結果も渡さない', async () => {
        const s = setup();
        const alice = await s.user('alice', 'admin');
        const { input, typed } = await prepare(s, alice);
        const { id } = await s.ok(s.ask(alice.ai, operation, input));
        const { request } = await s.ok(s.approve(alice.cookie, id, undefined, typed));
        expect((await s.read(alice.ai, id)).result).toEqual(request.result);
        const admin = await s.user('frank', 'admin');
        const role = { role: 'member' };
        await s.ok(s.call('PATCH', `/admin/users/${alice.userId}`, admin.cookie, role));
        for (const reader of [alice.ai, alice.cookie]) {
          expect(await s.read(reader, id)).toMatchObject({ state: 'succeeded', result: null });
        }
      });
    },
  );

  it('断られた操作のわけも、管理者でなくなれば渡さない', async () => {
    const s = setup();
    const alice = await s.user('alice', 'admin');
    const input = { id: alice.userId, role: 'member' };
    const { id } = await s.ok(s.ask(alice.ai, 'admin.users.update', input));
    await s.ok(s.approve(alice.cookie, id));
    expect((await s.read(alice.ai, id)).error).toMatchObject({ code: 'OWN_ROLE' });
    const admin = await s.user('frank', 'admin');
    await s.ok(s.call('PATCH', `/admin/users/${alice.userId}`, admin.cookie, { role: 'member' }));
    for (const reader of [alice.ai, alice.cookie]) {
      expect(await s.read(reader, id)).toMatchObject({ state: 'failed', error: null });
    }
  });

  describe('サイトの設定', () => {
    const admin = async () => {
      const s = setup();
      const alice = await s.user('alice', 'admin');
      const review = async (operation: string, input: unknown) => {
        const { id } = await s.ok(s.ask(alice.ai, operation, input));
        return { id: id as string, ...(await s.review(alice.cookie, id)) };
      };
      const mail = (body: object) =>
        s.ok(s.call('PATCH', '/admin/settings/mail', alice.cookie, body));
      return { s, alice, ask: review, mail };
    };
    const blocked = { seen: null, error: { code: 'SETTING_MANAGED_BY_ENV' } };

    it('秘密の値を入れた依頼は、値を返さずに断り、入力の形にも出さない', async () => {
      const { s, alice } = await admin();
      const cases = [
        ['admin.mailSettings.update', { ...MAIL, password: 'himitsu', base: NO_MAIL }],
        ['admin.mailSettings.test', { settings: { ...MAIL, password: 'himitsu' } }],
        ['admin.ssoSettings.update', { ...SSO, clientSecret: 'himitsu', base: NO_SSO }],
        ['admin.ssoSettings.check', { settings: { ...SSO, clientSecret: 'himitsu' } }],
      ] as const;
      for (const [operation, input] of cases) {
        const res = await s.ask(alice.ai, operation, input);
        const text = await res.text();
        expect([res.status, text]).toEqual([400, expect.stringContaining('依頼に入れられない')]);
        expect(text).not.toContain('himitsu');
        const { operations } = await s.ok(
          s.call('GET', `/requestable-operations?operation=${operation}`, alice.ai),
        );
        expect(JSON.stringify(operations[0].inputSchema)).not.toMatch(/password|clientSecret/);
      }
    });

    it('秘密の値が要るのに入力しなければ、依頼を終わらせずに知らせ、入力すると実行できる', async () => {
      const { s, alice, ask } = await admin();
      const mail = await ask('admin.mailSettings.update', { ...MAIL, base: NO_MAIL });
      const sso = await ask('admin.ssoSettings.check', { settings: SSO });
      expect(await s.refused(s.approve(alice.cookie, mail.id))).toEqual([
        422,
        'MAIL_PASSWORD_REQUIRED',
      ]);
      expect(await s.refused(s.approve(alice.cookie, sso.id))).toEqual([
        422,
        'SSO_SECRET_REQUIRED',
      ]);
      // 空白だけのシークレットは使えないので、入力していないのと同じに扱う
      expect(await s.refused(s.approve(alice.cookie, sso.id, undefined, ' '))).toEqual([
        422,
        'SSO_SECRET_REQUIRED',
      ]);
      expect((await s.read(alice.ai, sso.id)).state).toBe('pending');
      const done = await s.ok(s.approve(alice.cookie, mail.id, undefined, 'himitsu'));
      expect(done.request.state).toBe('succeeded');
      expect(s.ssoServer.connector.connected).toEqual([]);
    });

    it('保存したパスワードは、サーバーを変えない依頼でだけ省ける', async () => {
      const { s, alice, ask, mail } = await admin();
      await mail({ ...MAIL, password: 'himitsu', base: NO_MAIL });
      const renamed = await ask('admin.mailSettings.update', {
        ...MAIL,
        fromName: '名前',
        base: MAIL,
      });
      expect(renamed.secretInput).toEqual({ name: 'password', required: false });
      const moved = { ...MAIL, host: 'evil.example.com' };
      expect((await ask('admin.mailSettings.test', { settings: moved })).secretInput).toEqual({
        name: 'password',
        required: true,
      });
      const stopped = { ...MAIL, host: '', base: MAIL };
      expect((await ask('admin.mailSettings.update', stopped)).secretInput).toBeNull();
      expect((await s.ok(s.approve(alice.cookie, renamed.id))).request.result).toMatchObject({
        fromName: '名前',
        hasPassword: true,
      });
    });

    it('依頼の内容を省いて試すと、いまの設定のつなぐ先を見せ、確かめたあとに変われば試さない', async () => {
      const { s, alice, ask, mail } = await admin();
      await mail({ ...MAIL, password: 'himitsu', base: NO_MAIL });
      const test = await ask('admin.mailSettings.test', {});
      expect(test).toMatchObject({
        target: [
          { field: 'mailTo', value: 'alice@example.com' },
          { field: 'server', value: 'mail.example.com:587' },
        ],
        secretInput: null,
      });
      const next = { ...MAIL, port: 2525 };
      await mail({ ...next, password: 'himitsu', base: MAIL });
      const changed = [409, 'REQUEST_TARGET_CHANGED'];
      expect(await s.refused(s.approve(alice.cookie, test.id, test.seen))).toEqual(changed);
      expect(s.mailServer.sender.sent).toEqual([]);
      for (const _ of [1, 2]) await s.ok(s.approve(alice.cookie, test.id, undefined));
      // 続けて押しても、送るのは 1 回だけ
      expect(s.mailServer.sender.sent).toHaveLength(1);
      expect((await ask('admin.ssoSettings.check', {})).target).toEqual([
        { field: 'server', value: null, detail: null },
      ]);
      expect((await ask('admin.semanticSearchSettings.check', {})).target).toEqual([
        { field: 'server', value: null, detail: null },
      ]);
    });

    it('確かめたあとに設定が変われば実行せず、もとの設定が違う依頼は何も変えない', async () => {
      const { s, alice, ask } = await admin();
      const change = (message: string, base: string) =>
        ask('admin.announcement.update', { message, base: { message: base } });
      const first = await change('AI の文', '');
      const update = { message: '人の文', base: { message: '' } };
      await s.ok(s.call('PATCH', '/admin/settings/announcement', alice.cookie, update));
      const changed = [409, 'REQUEST_TARGET_CHANGED'];
      expect(await s.refused(s.approve(alice.cookie, first.id, first.seen))).toEqual(changed);
      const { request } = await s.ok(s.approve(alice.cookie, first.id));
      // いまの設定（data.current）は、頼まれていないので依頼した側に渡さない
      expect(request).toMatchObject({
        state: 'failed',
        error: { code: 'CONFLICT', message: expect.any(String) },
      });
      expect(request.error).not.toHaveProperty('data');
      expect(await s.ok(s.call('GET', '/admin/settings/announcement', alice.cookie))).toEqual({
        message: '人の文',
      });
    });

    it('環境変数で決めた設定は、変えることも、ほかの値で試すこともできないと、実行する前に分かる', async () => {
      const { s, ask } = await admin();
      const connection = { url: 'smtp://env.example.com' } as MailConnection;
      Object.assign(s.mailServer, { env: { connection, settings: { ...MAIL, port: 25 } } });
      expect(await ask('admin.mailSettings.update', { ...MAIL, base: MAIL })).toMatchObject(
        blocked,
      );
      expect(await ask('admin.mailSettings.test', { settings: MAIL })).toMatchObject(blocked);
      expect(await ask('admin.mailSettings.test', {})).toMatchObject({
        target: [{ field: 'mailTo' }, { field: 'server', value: 'mail.example.com:25' }],
        error: null,
      });
      // ログインの設定は、環境変数で決めた項目を変えるときだけ断る
      s.loginEnv.emailDomains = ['example.com'];
      const base = { emailDomains: ['example.com'], requireApproval: false, emailGuide: '' };
      const login = (next: object) => ask('admin.loginSettings.update', { ...base, ...next, base });
      expect(await login({ emailDomains: ['example.org'] })).toMatchObject(blocked);
      // 書き方だけが違うドメインは、変えたことにならない
      const written = {
        emailDomains: ['@Example.com', 'example.com '],
        requireApproval: true,
        emailGuide: '',
      };
      // 画面で「変更なし」と分かるよう、保存する形にそろえた値も返す
      expect(await login(written)).toMatchObject({
        error: null,
        current: { emailDomains: ['example.com'], requireApproval: false, emailGuide: '' },
        next: { emailDomains: ['example.com'], requireApproval: true, emailGuide: '' },
      });
    });

    it('使えない項目のある文面は、どこが違うかを依頼した側にも伝える', async () => {
      const { s, alice, ask } = await admin();
      const texts = { subject: '承認しました', text: '{{なし}}' };
      const { id } = await ask('admin.mailTemplates.preview', {
        kind: 'approved',
        ja: texts,
        en: texts,
      });
      await s.ok(s.approve(alice.cookie, id));
      expect((await s.read(alice.ai, id)).error).toMatchObject({
        code: 'MAIL_TEMPLATE_INVALID',
        data: { locale: 'ja', reason: 'unknown_variable', name: 'なし' },
      });
    });

    it('つないだ先の返事に保存できない文字があっても、除いて結果に残す', async () => {
      const { s, alice, ask, mail } = await admin();
      await mail({ ...MAIL, username: '', base: NO_MAIL });
      s.mailServer.sender.failure = ['other', 'J\0\0 8.4\ud800', null];
      const { id } = await ask('admin.mailSettings.test', {});
      await s.ok(s.approve(alice.cookie, id));
      expect((await s.read(alice.ai, id)).result).toMatchObject({
        failure: { reason: 'other', response: 'J 8.4' },
      });
    });

    it('メールの文面は、日英の変更前と変更後を上限まで書いても依頼できる', async () => {
      const { ask } = await admin();
      const long = { subject: '件'.repeat(200), text: '文'.repeat(10_000) };
      const texts = { ja: long, en: long };
      const asked = await ask('admin.mailTemplates.update', {
        kind: 'approved',
        ...texts,
        base: texts,
      });
      expect(asked.error).toBeNull();
    });
  });

  describe('稼働状況の復旧と Webhook', () => {
    /** 依頼を本人が開いたときに出る、実行できないわけ */
    const problem = async (s: Setup, alice: Person, operation: string, input: unknown) => {
      const { id } = await s.ok(s.ask(alice.ai, operation, input));
      const { error, seen } = await s.review(alice.cookie, id);
      expect(seen).toBeNull();
      return error?.code;
    };

    it('自動でやり直すものと、もう失敗していないものは、実行する前に知らせる', async () => {
      const s = setup();
      const alice = await s.user('alice', 'admin');
      await useSemanticSearch(s, alice);
      const waiting = await failedEvent(s, { type: 'note.trashed', noteId: 'n-1' }, 1);
      await failedEmbedding(s, 'n-1', after(DAY_MS));
      const hook = await addWebhook(s, alice);
      for (const [operation, id] of [
        ['admin.deliveries.retry', waiting],
        ['admin.deliveries.retry', 'missing'],
        ['admin.semanticIndex.retry', 'n-1'],
        ['admin.semanticIndex.retry', 'missing'],
        ['admin.webhooks.retry', hook.id],
      ] as const) {
        expect([operation, id, await problem(s, alice, operation, { id })]).toEqual([
          operation,
          id,
          'NOTHING_TO_RETRY',
        ]);
      }
    });

    it('失敗した一覧に載り切らないものも、やり直せる', async () => {
      const s = setup();
      const alice = await s.user('alice', 'admin');
      await useSemanticSearch(s, alice);
      const events = Array.from({ length: 101 }, (_, n) => `n-${n + 1}`);
      s.events.push(...events.map((noteId) => ({ type: 'note.trashed', noteId }) as const));
      const ids = new Set<string>();
      for (
        let at = now;
        ids.size < events.length;
        at = after(at.getTime() - now.getTime() + DAY_MS)
      ) {
        const { failed } = await s.outbox.deliver(200, at, async () => {
          throw new Error('失敗');
        });
        for (const { id, nextAttemptAt } of failed) if (nextAttemptAt === null) ids.add(id);
      }
      for (const noteId of events) await failedEmbedding(s, noteId);
      const statuses = () =>
        Promise.all(
          ['/admin/deliveries', '/admin/semantic-index'].map((path) =>
            s.ok(s.call('GET', path, alice.cookie)),
          ),
        );
      const [delivery, embedding] = await statuses();
      expect([delivery, embedding]).toMatchObject([{ quarantined: 101 }, { quarantined: 101 }]);
      const hiddenEvent = [...ids].find(
        (id) => !delivery.failed.some((one: { id: string }) => one.id === id),
      );
      const hiddenNote = events.find(
        (id) => !embedding.failed.some((one: { noteId: string }) => one.noteId === id),
      );
      for (const [operation, id] of [
        ['admin.deliveries.retry', hiddenEvent],
        ['admin.semanticIndex.retry', hiddenNote],
      ] as const) {
        expect(id).toBeDefined();
        const asked = await s.ok(s.ask(alice.ai, operation, { id }));
        expect((await s.review(alice.cookie, asked.id)).error).toBeNull();
        expect(await s.ok(s.approve(alice.cookie, asked.id))).toMatchObject({
          request: { state: 'succeeded' },
        });
      }
      expect(await statuses()).toMatchObject([{ quarantined: 100 }, { quarantined: 100 }]);
    });

    it('意味検索を設定していなければ、そう知らせて断る', async () => {
      const s = setup();
      const alice = await s.user('alice', 'admin');
      expect(await problem(s, alice, 'admin.semanticIndex.retry', { id: 'n-1' })).toBe(
        'SEMANTIC_SEARCH_NOT_CONFIGURED',
      );
    });

    it('確かめたあとに自動で届いたら、やり直さない', async () => {
      const s = setup();
      const alice = await s.user('alice', 'admin');
      const hook = await addWebhook(s, alice, { failed: true });
      const { id } = await s.ok(s.ask(alice.ai, 'admin.webhooks.retry', { id: hook.id }));
      const { seen } = await s.review(alice.cookie, id);
      await s.webhooks.recordDelivered(hook.id, 1, now);
      expect(await s.refused(s.approve(alice.cookie, id, seen))).toEqual([
        409,
        'REQUEST_TARGET_CHANGED',
      ]);
      expect((await s.review(alice.cookie, id)).error.code).toBe('NOTHING_TO_RETRY');
    });

    it('コメントと添付ファイルのイベントは、ID で見せる。もうないノートも ID で見せる', async () => {
      const s = setup();
      const alice = await s.user('alice', 'admin');
      const target = async (event: DomainEvent) => {
        const input = { id: await failedEvent(s, event) };
        const { id } = await s.ok(s.ask(alice.ai, 'admin.deliveries.retry', input));
        const review = await s.review(alice.cookie, id);
        await s.ok(s.approve(alice.cookie, id));
        await s.outbox.deliver(10, now, async () => {});
        return review.target[1];
      };
      expect([
        await target({ type: 'comment.posted', noteId: 'n-1', commentId: 'c-1' }),
        await target({ type: 'attachment.deleted', attachmentId: 'a-1' }),
        await target({ type: 'note.purged', noteId: 'n-1' }),
      ]).toEqual([
        { field: 'comment', value: 'c-1', detail: null },
        { field: 'attachment', value: 'a-1', detail: null },
        { field: 'note', value: 'n-1', detail: null },
      ]);
    });

    it('追加する URL は、書き方をごまかせないよう、実際に送る形で見せる', async () => {
      const s = setup();
      const alice = await s.user('alice', 'admin');
      const url = 'https://evil.example\\.hooks.example.com/k';
      const { id } = await s.ok(s.ask(alice.ai, 'admin.webhooks.create', { url }));
      const { target } = await s.review(alice.cookie, id);
      expect(target).toMatchObject([{ value: 'https://evil.example/.hooks.example.com/k' }]);
      await s.ok(s.approve(alice.cookie, id));
      expect(await webhooksOf(s, alice)).toMatchObject([{ url: target[0].value }]);
    });

    it('送信を許していないホストと、もうない送り先は、実行する前に知らせる', async () => {
      const s = setup();
      const alice = await s.user('alice', 'admin');
      s.blockedHosts.add('hooks.example.com');
      expect(await problem(s, alice, 'admin.webhooks.create', { url: HOOK })).toBe(
        'HOST_NOT_ALLOWED',
      );
      for (const operation of ['delete', 'retry', 'rotateSecret']) {
        expect(await problem(s, alice, `admin.webhooks.${operation}`, { id: 'missing' })).toBe(
          'WEBHOOK_NOT_FOUND',
        );
      }
    });

    it('同じ URL の送り先は最後に届いた日時で見分けられ、確かめたあとに届いても実行できる', async () => {
      const s = setup();
      const alice = await s.user('alice', 'admin');
      const [used, unused] = [await addWebhook(s, alice), await addWebhook(s, alice)];
      const shown = async ({ id }: { id: string }) => {
        const asked = await s.ok(s.ask(alice.ai, 'admin.webhooks.delete', { id }));
        const { target, seen } = await s.review(alice.cookie, asked.id);
        return { id: asked.id, target, seen };
      };
      await s.webhooks.recordDelivered(used.id, 1, now);
      const [first, second] = [await shown(used), await shown(unused)];
      const delivered = (value: string | null) => ({ field: 'lastDelivered', value, detail: null });
      expect(first.target).toContainEqual(delivered(now.toISOString()));
      expect(second.target).toContainEqual(delivered(null));
      await s.webhooks.recordDelivered(unused.id, 1, now);
      expect((await s.review(alice.cookie, second.id)).seen).toBe(second.seen);
    });

    it('Webhook の署名の値は、続けて 2 回押しても 1 回だけ発行し、依頼元には渡さない', async () => {
      const s = setup();
      const alice = await s.user('alice', 'admin');
      const { id } = await s.ok(s.ask(alice.ai, 'admin.webhooks.create', { url: HOOK }));
      const { seen } = await s.review(alice.cookie, id);
      const [first, again] = await Promise.all([
        s.ok(s.approve(alice.cookie, id, seen)),
        s.ok(s.approve(alice.cookie, id, seen)),
      ]);
      const issued = [first.secret, again.secret].filter((secret) => secret !== null);
      expect(issued).toEqual([WEBHOOK_SECRET]);
      expect(await webhooksOf(s, alice)).toHaveLength(1);
      expect(JSON.stringify(await s.read(alice.ai, id))).not.toContain(issued[0]);
    });
  });

  it('頼んだあとに相手の状態か、引き継ぐノートが変わったら、確かめ直すまで実行しない', async () => {
    const s = setup();
    const { cookie, ai } = await s.user('alice', 'admin');
    const { from, noteId, admin } = await leftNote(s);
    const enable = await s.ok(s.ask(ai, 'admin.users.enable', { id: from.userId }));
    const input = { id: from.userId, to: 'carol' };
    const transfer = await s.ok(s.ask(ai, 'admin.users.transferNotes', input));
    const seen = {
      enable: (await s.review(cookie, enable.id)).seen,
      transfer: (await s.review(cookie, transfer.id)).seen,
    };
    const changed = [409, 'REQUEST_TARGET_CHANGED'];
    await s.ok(s.call('PATCH', `/admin/users/${from.userId}`, admin, { role: 'admin' }));
    expect(await s.refused(s.approve(cookie, enable.id, seen.enable))).toEqual(changed);
    await s.ok(s.call('PATCH', `/admin/users/${from.userId}`, admin, { role: 'member' }));
    // 待つ間に、ほかの管理者が引き継いだ
    await s.ok(s.call('POST', `/admin/users/${from.userId}/transfer-notes`, admin, input));
    expect(await s.refused(s.approve(cookie, transfer.id, seen.transfer))).toEqual(changed);
    expect((await s.review(cookie, transfer.id)).target.slice(3)).toEqual([
      { field: 'transferredNote', value: null, detail: null },
    ]);
    const { author } = await s.ok(s.call('GET', `/notes/${noteId}`, from.reader));
    expect(author.handle).toBe('carol');
  });

  it('引き継ぐノートを選んだ依頼は、選んだものだけを見せ、件数が合わなければ実行できない', async () => {
    const s = setup();
    const { cookie, ai } = await s.user('alice', 'admin');
    const { from } = await leftNote(s, ['2 つ目']);
    const review = async (count: number, noteNumbers: number[], totalNotes = 2) => {
      const selection = { noteNumbers, bookIds: [], totalNotes, totalBooks: 0 };
      const expected = { count, changed: 0, books: 0, selection };
      const input = { id: from.userId, to: 'carol', expected };
      const { id } = await s.ok(s.ask(ai, 'admin.users.transferNotes', input));
      return s.review(cookie, id);
    };
    expect((await review(1, [2])).target.slice(3)).toEqual([
      { field: 'transferredNote', value: '2 つ目', detail: '#2' },
    ]);
    // 件数か全体の数が違う、選んでいない、対象にないノートを選んだ
    for (const refused of [review(2, [2]), review(1, [2], 1), review(0, []), review(1, [9])]) {
      expect(await refused).toMatchObject({ seen: null, error: { code: 'TRANSFER_CHANGED' } });
    }
    const unknown = { id: from.userId, to: 'nobody' };
    const { id } = await s.ok(s.ask(ai, 'admin.users.transferNotes', unknown));
    expect(await s.review(cookie, id)).toMatchObject({
      seen: null,
      error: { code: 'NEW_OWNER_NOT_FOUND' },
    });
  });

  it('ノートの引き継ぎは、最近ログインしていなければ実行しない', async () => {
    const s = setup();
    const { userId, ai } = await s.user('alice', 'admin');
    const { from } = await leftNote(s);
    const old = await s.signIn(userId, null);
    const input = { id: from.userId, to: 'carol' };
    const { id } = await s.ok(s.ask(ai, 'admin.users.transferNotes', input));
    expect(await s.refused(s.approve(old, id))).toEqual([403, 'RECENT_LOGIN_REQUIRED']);
    expect((await s.read(ai, id)).state).toBe('pending');
  });

  it('全員の公開ノートの ZIP は、許した管理者が管理者でなくなると受け取れない', async () => {
    const s = setup();
    const alice = await s.user('alice', 'admin');
    await publishNote(s, alice, '公開');
    const { id } = await s.ok(s.ask(alice.ai, 'notes.exportZip'));
    const { path } = (await s.ok(s.approve(alice.cookie, id))).request.result;
    const download = async () => {
      const { url } = await s.ok(s.call('POST', '/download-urls', alice.ai, { path }));
      return s.app.request(new URL(url).pathname);
    };
    const file = await download();
    expect(file.headers.get('content-type')).toBe('application/zip');
    // 読み終えるまで、次の書き出しは待たされる
    await file.arrayBuffer();
    const admin = await s.user('root', 'admin');
    const role = { role: 'member' };
    await s.ok(s.call('PATCH', `/admin/users/${alice.userId}`, admin.cookie, role));
    expect(await s.refused(download())).toEqual([403, 'FORBIDDEN']);
  });

  it('依頼できる操作の一覧と、1 つを選んだときの入力の形を返す', async () => {
    const s = setup();
    const { ai } = await s.user('alice');
    const { operations } = await s.ok(s.call('GET', '/requestable-operations', ai));
    expect(operations.map(({ operation }: { operation: string }) => operation)).toEqual(
      requestableOperation.options,
    );
    expect(
      operations.find((o: { operation: string }) => o.operation === 'me.tokens.create'),
    ).toEqual({
      operation: 'me.tokens.create',
      summary: 'API トークンの発行',
      writes: true,
      recentLogin: true,
      adminOnly: false,
      description: null,
      inputSchema: null,
    });
    const named = (operation: string) =>
      operations.find((o: { operation: string }) => o.operation === operation);
    // POST でも、読むだけなら notes:read のトークンで依頼できる
    expect(named('admin.notes.get')).toMatchObject({ writes: false, adminOnly: true });
    for (const read of [
      'mailTemplates.preview',
      'semanticSearchSettings.check',
      'ssoSettings.check',
    ]) {
      expect(named(`admin.${read}`)).toMatchObject({ writes: false });
    }
    expect(named('admin.mailSettings.test')).toMatchObject({ writes: true });
    expect(named('admin.users.update')).toMatchObject({ writes: true, adminOnly: true });
    expect(named('notes.exportZip')).toMatchObject({ writes: false, adminOnly: true });
    const one = await s.ok(s.call('GET', '/requestable-operations?operation=notes.purge', ai));
    expect(one.operations).toEqual([
      expect.objectContaining({
        operation: 'notes.purge',
        description: expect.stringContaining('元に戻せない'),
        inputSchema: expect.objectContaining({
          properties: { params: expect.anything(), headers: expect.anything() },
        }),
      }),
    ]);
  });

  it('形の違う入力、知らない項目、確認した番号のない依頼は、本人に見せる前に断る', async () => {
    const s = setup();
    const { ai } = await s.user('alice');
    const badRequest = [400, 'BAD_REQUEST'];
    expect(await s.refused(s.ask(ai, 'admin.nothing'))).toEqual(badRequest);
    expect(await s.refused(s.ask(ai, 'me.tokens.revoke', {}))).toEqual(badRequest);
    expect(await s.refused(s.ask(ai, 'me.tokens.revoke', null))).toEqual(badRequest);
    const extra = await s.ask(ai, 'me.tokens.revert', {
      tokenId: 't',
      since: null,
      selected: [{ id: 'n', revision: 1, version: 2 }],
      force: true,
    });
    expect((await extra.json()).title).toBe(
      'me.tokens.revert の input にない項目です: selected[0].version、force',
    );
    const large = { tokenId: 'x'.repeat(OPERATION_REQUEST_INPUT_MAX_KIB * 1024) };
    expect(await s.refused(s.ask(ai, 'me.tokens.writes', large))).toEqual(badRequest);
    expect(await s.refused(s.ask(ai, 'notes.purge', { params: { id: 'n' } }))).toEqual([
      428,
      'PRECONDITION_REQUIRED',
    ]);
  });

  it('依頼を通しても、トークンの権限は広がらない', async () => {
    const s = setup();
    const { userId, cookie, ai } = await s.user('alice', 'admin');
    const scopes = ['notes:read'];
    s.tokens.insert({ secret: 'read', userId, scopes, expiresAt: null, revokedAt: null });
    const forbidden = [403, 'FORBIDDEN'];
    const token = (scope: string) => ({ name: 'x', scopes: [scope], expiresInDays: null });
    // 読むだけのトークンは、書き込む操作も、書けるトークンの発行も依頼できない
    expect(
      await s.refused(
        s.ask('Bearer read', 'me.update', { displayName: 'x', baseDisplayName: 'alice' }),
      ),
    ).toEqual(forbidden);
    expect(await s.refused(s.ask('Bearer read', 'me.tokens.create', token('notes:write')))).toEqual(
      forbidden,
    );
    expect(await s.refused(s.ask(ai, 'me.tokens.create', token('usage:read')))).toEqual(forbidden);
    await s.ok(s.ask('Bearer read', 'me.tokens.list'));
    // 同じ人のほかのトークンには、状態だけを見せる
    const { id } = await s.ok(s.ask(ai, 'me.tokens.list'));
    await s.ok(s.approve(cookie, id));
    expect(await s.read('Bearer read', id)).toMatchObject({
      state: 'succeeded',
      input: null,
      result: null,
    });
    expect(
      await s.refused(s.call('POST', `/operation-requests/${id}/cancel`, 'Bearer read')),
    ).toEqual([404, 'REQUEST_NOT_FOUND']);
    expect(await s.refused(s.ask(cookie, 'me.tokens.list'))).toEqual(forbidden);
  });

  it('続けて 2 回押しても 1 回だけ実行し、終わったあとの押し直しでは秘密の値を返さない', async () => {
    const s = setup();
    const { cookie, ai } = await s.user('alice');
    const input = { name: '新しい', scopes: ['notes:read'], expiresInDays: null };
    const { id } = await s.ok(s.ask(ai, 'me.tokens.create', input));
    const answers = await Promise.all([s.approve(cookie, id), s.approve(cookie, id)]);
    const secrets = (await Promise.all(answers.map(s.ok))).map(({ secret }) => secret);
    expect(secrets.filter((secret) => secret !== null)).toHaveLength(1);
    expect((await s.ok(s.approve(cookie, id))).secret).toBeNull();
    const { tokens } = await s.ok(s.call('GET', '/me/tokens', cookie));
    expect(tokens).toHaveLength(2);
    // 秘密の値は、保存した結果にも残らない
    expect(JSON.stringify(await s.read(ai, id))).not.toContain(
      secrets.find((secret) => secret !== null),
    );
  });

  it('最近ログインしていなければ、依頼を終わらせずにログインを求め、ログインし直すと続けられる', async () => {
    const s = setup();
    const { userId, ai } = await s.user('alice');
    const old = await s.signIn(userId, null);
    const input = { name: '新しい', scopes: ['notes:read'], expiresInDays: null };
    const { id } = await s.ok(s.ask(ai, 'me.tokens.create', input));
    expect(await s.refused(s.approve(old, id))).toEqual([403, 'RECENT_LOGIN_REQUIRED']);
    expect((await s.read(ai, id)).state).toBe('pending');
    const done = await s.ok(s.approve(await s.signIn(userId), id));
    expect(done.request.state).toBe('succeeded');
  });

  it('期限が切れるか、依頼したトークンが失効したら、実行しない', async () => {
    const s = setup();
    const { userId, cookie, ai, tokenId } = await s.user('alice');
    const { id } = await s.ok(
      s.ask(ai, 'me.update', { displayName: 'x', baseDisplayName: 'alice' }),
    );
    const { seen } = await s.review(cookie, id);
    s.clock.current = after(30 * 60_000);
    expect((await s.ok(s.approve(cookie, id, seen))).request.state).toBe('expired');
    const later = await s.ok(
      s.ask(ai, 'me.update', { displayName: 'x', baseDisplayName: 'alice' }),
    );
    expect(later.id).not.toBe(id);
    await s.tokens.revoke(userId, tokenId, s.clock.now());
    expect((await s.ok(s.approve(cookie, later.id, seen))).request.state).toBe('expired');
    expect((await s.ok(s.call('GET', '/me', cookie))).displayName).toBe('alice');
  });

  it('確かめたあとに対象が変わっていれば実行せず、確かめ直すと実行できる', async () => {
    const s = setup();
    const { cookie, ai } = await s.user('alice');
    const { id } = await s.ok(s.ask(ai, 'me.update', { locale: 'en' }));
    const { seen } = await s.review(cookie, id);
    await s.ok(s.call('PATCH', '/me', cookie, { locale: 'ja' }));
    expect(await s.refused(s.approve(cookie, id, seen))).toEqual([409, 'REQUEST_TARGET_CHANGED']);
    expect((await s.review(cookie, id)).current).toEqual({ locale: 'ja' });
    expect((await s.ok(s.approve(cookie, id))).request.state).toBe('succeeded');
  });

  it('まとめて戻すノートは、確かめたあとに書き込みが増えていれば実行しない', async () => {
    const s = setup();
    const alice = await s.user('alice');
    await createNote(s, alice, '1 つ目');
    const { id } = await s.ok(
      s.ask(alice.ai, 'me.tokens.revert', { tokenId: alice.tokenId, since: null }),
    );
    const { seen } = await s.review(alice.cookie, id);
    await createNote(s, alice, '2 つ目');
    expect(await s.refused(s.approve(alice.cookie, id, seen))).toEqual([
      409,
      'REQUEST_TARGET_CHANGED',
    ]);
  });

  it('まとめて戻すとき、確かめてから実行するまでに書き込みが増えても、確かめたノートだけを戻す', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const first = await createNote(s, alice, '1 つ目');
    const input = { tokenId: alice.tokenId, since: null };
    const { id } = await s.ok(s.ask(alice.ai, 'me.tokens.revert', input));
    const { seen } = await s.review(alice.cookie, id);
    // 確かめ直したあと、実行を始めるところで割り込む
    const start = s.operationRequests.start.bind(s.operationRequests);
    s.operationRequests.start = async (...args) => {
      await createNote(s, alice, '2 つ目');
      return start(...args);
    };
    const { request } = await s.ok(s.approve(alice.cookie, id, seen));
    expect(request.result.notes.map((note: { id: string }) => note.id)).toEqual([first.id]);
  });

  it('最初に読むノートを消したあとでも、そのまま案内の文だけを直せて、選んだままのものも見せる', async () => {
    const s = setup();
    const alice = await s.user('alice', 'admin');
    const id = await publishNote(s, alice, '最初に読むノート');
    const path = '/admin/settings/site-guide';
    const { ja, en } = await s.ok(s.call('GET', path, alice.cookie));
    const chosen = { ja, en, startHere: { kind: 'note', id } };
    const base = { ja, en, startHere: null };
    await s.ok(s.call('PATCH', path, alice.cookie, { ...chosen, base }));
    const input = { ...chosen, ja: '書き直した', base: chosen };
    const target = async () => {
      const asked = await s.ok(s.ask(alice.ai, 'admin.siteGuide.update', input));
      const { target, seen } = await s.review(alice.cookie, asked.id);
      return { target, approve: () => s.ok(s.approve(alice.cookie, asked.id, seen)) };
    };
    const row = { field: 'startHere', detail: id };
    expect((await target()).target).toEqual([{ ...row, value: '最初に読むノート' }]);
    await trashDraft(s.app, id, { authorization: alice.ai });
    const gone = await target();
    expect(gone.target).toEqual([{ ...row, value: null }]);
    await gone.approve();
    expect(await s.ok(s.call('GET', path, alice.cookie))).toMatchObject({ ja: '書き直した' });
  });

  it('「まず読んでほしい」を、確かめたあとにほかの画面で変えていれば実行しない', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const [a, b] = [await publishNote(s, alice, '同じ題'), await publishNote(s, alice, '同じ題')];
    const input = { baseNoteIds: [], noteIds: [a] };
    const { id } = await s.ok(s.ask(alice.ai, 'me.pickNotes', input));
    const { seen } = await s.review(alice.cookie, id);
    await s.ok(s.call('PUT', '/me/picked-notes', alice.cookie, { baseNoteIds: [], noteIds: [b] }));
    expect(await s.refused(s.approve(alice.cookie, id, seen))).toEqual([
      409,
      'REQUEST_TARGET_CHANGED',
    ]);
    expect((await s.review(alice.cookie, id)).target).toEqual([
      { field: 'currentPickedNote', value: '同じ題', detail: b },
      { field: 'pickedNote', value: '同じ題', detail: a },
    ]);
    // 見せた並びのとおりにする（あとから選んだノートと合わせない）
    const { request } = await s.ok(s.approve(alice.cookie, id));
    expect(request.result.pickedNotes.map((note: { id: string }) => note.id)).toEqual([a]);
  });

  describe('自分のノートの書き出し（me.exportZip）', () => {
    /** 許した書き出しの一時 URL を発行して開く */
    const download = async (s: Setup, ai: string, path: string) => {
      const { url } = await s.ok(s.call('POST', '/download-urls', ai, { path }));
      return s.app.request(new URL(url).pathname);
    };

    it('本人が許すと、依頼したトークンだけが一時 URL で受け取れる', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const { userId } = alice;
      const read = { userId, scopes: ['notes:read'], expiresAt: null, revokedAt: null };
      s.tokens.insert({ ...read, secret: 'read' });
      await createNote(s, alice, '書き出す');
      // 読むだけのトークンでも頼める
      const { id } = await s.ok(s.ask('Bearer read', 'me.exportZip', { mode: 'all' }));
      const path = `/api/v1/operation-requests/${id}/file`;
      expect(await s.refused(download(s, 'Bearer read', path))).toEqual([404, 'NOT_FOUND']);
      const { request } = await s.ok(s.approve(alice.cookie, id));
      expect(request.result).toEqual({ path });
      const file = await download(s, 'Bearer read', path);
      expect([file.status, file.headers.get('content-type')]).toEqual([200, 'application/zip']);
      const zip = Buffer.from(await file.arrayBuffer());
      expect([zip.subarray(0, 2).toString(), zip.includes('README.md')]).toEqual(['PK', true]);
      expect(await s.refused(download(s, alice.ai, path))).toEqual([404, 'NOT_FOUND']);
      // 一時 URL を通さなければ受け取れない
      const direct = await s.app.request(path, { headers: { authorization: 'Bearer read' } });
      expect(direct.status).toBe(404);
    });

    it('ほかの操作の依頼からは受け取れない', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const { id } = await s.ok(s.ask(alice.ai, 'me.tokens.list'));
      await s.ok(s.approve(alice.cookie, id));
      const path = `/api/v1/operation-requests/${id}/file`;
      expect(await s.refused(download(s, alice.ai, path))).toEqual([404, 'NOT_FOUND']);
    });

    it('受け取れるのは、依頼から 2 時間の間だけ', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const { id } = await s.ok(s.ask(alice.ai, 'me.exportZip', { mode: 'all' }));
      const { request } = await s.ok(s.approve(alice.cookie, id));
      const issue = () =>
        s.ok(s.call('POST', '/download-urls', alice.ai, { path: request.result.path }));
      s.clock.current = after(OPERATION_REQUEST_KEPT_MS - 1);
      const { url } = await issue();
      s.clock.current = after(OPERATION_REQUEST_KEPT_MS);
      expect(await s.refused(s.app.request(new URL(url).pathname))).toEqual([404, 'NOT_FOUND']);
    });

    it('選んだノートの ID が大文字でも、本人が許せる', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const { id: noteId, version } = await createNote(s, alice, '書き出す');
      const input = { mode: 'selected', id: [noteId.toUpperCase()], version: [String(version)] };
      const { id } = await s.ok(s.ask(alice.ai, 'me.exportZip', input));
      expect((await s.review(alice.cookie, id)).target).toEqual([
        { field: 'note', value: '書き出す', detail: noteId },
      ]);
    });

    it('選んだノートが、確かめる前に変わっていれば見せず、許したあとに変わっていれば渡さない', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const { id: noteId, version } = await createNote(s, alice, '書き出す');
      const input = { mode: 'selected', id: [noteId], version: [String(version)] };
      const { id } = await s.ok(s.ask(alice.ai, 'me.exportZip', input));
      const { request } = await s.ok(s.approve(alice.cookie, id));
      const edit = { markdown: '直した' };
      await s.ok(s.call('PATCH', `/notes/${noteId}`, alice.cookie, edit, version));
      expect(await s.refused(download(s, alice.ai, request.result.path))).toEqual([
        409,
        'CONFLICT',
      ]);
      const again = await s.ok(s.ask(alice.ai, 'me.exportZip', input));
      expect((await s.review(alice.cookie, again.id)).error.code).toBe('CONFLICT');
    });

    it('ほかの人のノートは選べない', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const { id: noteId } = await createNote(s, await s.user('bob'), 'bob の');
      const { id } = await s.ok(
        s.ask(alice.ai, 'me.exportZip', { mode: 'selected', id: [noteId] }),
      );
      expect(await s.review(alice.cookie, id)).toMatchObject({
        target: [],
        seen: null,
        error: { code: 'NOT_FOUND' },
      });
    });
  });

  it('アイコンにできないファイルは、本人が実行する前に分かる', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const text = await upload(s, alice, 'a.txt', Buffer.from('文字'));
    // 画素のデータだけを大きくした PNG。種類は合っている
    const pixels = Buffer.alloc(12 + AVATAR_MAX_BYTES);
    pixels.writeUInt32BE(AVATAR_MAX_BYTES);
    pixels.write('IDAT', 4);
    const image = Buffer.concat([PNG.subarray(0, 33), pixels, PNG.subarray(-12)]);
    const large = await upload(s, alice, 'a.png', image);
    const others = await upload(s, bob, 'b.png', PNG);
    const reasonOf = async (attachmentId: string) => {
      const input = { headers: { 'if-match': '"none"' }, attachmentId };
      const { id } = await s.ok(s.ask(alice.ai, 'me.avatar.set', input));
      const { seen, error } = await s.review(alice.cookie, id);
      return [seen, error.code];
    };
    expect(await reasonOf(text.id)).toEqual([null, 'UNSUPPORTED_MEDIA_TYPE']);
    expect(await reasonOf(large.id)).toEqual([null, 'PAYLOAD_TOO_LARGE']);
    expect(await reasonOf(others.id)).toEqual([null, 'ATTACHMENT_NOT_FOUND']);
  });

  describe('秘密情報の警告を確かめたうえでの公開', () => {
    it('AI の公開を断った内容も、本人が見つかった文字列を見て実行すると公開する', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const { id: noteId, version, secrets } = await secretNote(s, alice);
      const body = { visibility: 'public', publishedRevision: null };
      expect(
        await s.refused(s.call('POST', `/notes/${noteId}/publish`, alice.ai, body, version)),
      ).toEqual([422, 'SECRETS_REFUSED']);
      const headers = { 'if-match': `"${version}"` };
      const input = { params: { id: noteId }, headers, body };
      const { id } = await s.ok(s.ask(alice.ai, 'notes.publish', input));
      const { seen, secrets: shown } = await s.review(alice.cookie, id);
      expect(shown).toEqual(secrets);
      // 確かめたあとに下書きが変われば、見ていない内容は公開しない
      const edit = { markdown: '別の鍵 abcd' };
      await s.ok(s.call('PATCH', `/notes/${noteId}`, alice.cookie, edit, version));
      expect(await s.refused(s.approve(alice.cookie, id, seen))).toEqual([
        409,
        'REQUEST_TARGET_CHANGED',
      ]);
      const { request } = await s.ok(s.approve(alice.cookie, id));
      expect(request).toMatchObject({ state: 'failed', error: { code: 'CONFLICT' } });
    });

    it('公開すると変わる関係を、相手のノートと条件を付けて見せ、確かめた関係だけを公開する', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const bob = await s.user('bob');
      const id = await publishNote(s, alice, 'push 済みの変更を取り消す');
      const other = await publishNote(s, bob, '直前のコミットを取り消す');
      const change = async (version: number, changes: unknown) =>
        s.ok(s.call('PATCH', `/notes/${id}/draft/relations`, alice.ai, changes, version));
      const relation = (kind: string, condition: string | null) => ({
        kind,
        condition,
        source: { heading: null, evidence: '本文' },
        target: { noteId: other, revision: 1, heading: null, evidence: '本文' },
      });
      const askFor = async (version: number, publishedRevision: number) => {
        const headers = { 'if-match': `"${version}"` };
        const body = { visibility: 'public', publishedRevision };
        return s.ok(s.ask(alice.ai, 'notes.publish', { params: { id }, headers, body }));
      };
      const shown = async (request: { id: string }) =>
        (await s.review(alice.cookie, request.id)).target.slice(1);
      const row = (field: string, detail: string | null) => ({
        field,
        value: '直前のコミットを取り消す',
        detail,
        page: `/notes/${other}`,
      });

      const added = await change(0, {
        add: [
          relation('exception_to', '共有ブランチに push 済みのとき'),
          relation('supplements', null),
          relation('depends_on', null),
          relation('resolves', null),
        ],
      });
      const request = await askFor(added.version, 1);
      const rows = [
        row('exceptedNote', '共有ブランチに push 済みのとき'),
        row('supplementedNote', null),
        row('requiredNote', null),
        row('resolvedNote', null),
      ];
      expect(await shown(request)).toEqual(rows);

      // 相手が読めなくなれば、題も ID も出さない
      const close = { visibility: 'private', publishedRevision: 1 };
      await s.ok(s.call('PUT', `/notes/${other}/visibility`, bob.cookie, close));
      expect(await shown(request)).toEqual(
        rows.map(({ field, detail }) => ({ field, value: null, detail })),
      );
      const open = { visibility: 'public', publishedRevision: 1 };
      await s.ok(s.call('PUT', `/notes/${other}/visibility`, bob.cookie, open));

      const { request: done } = await s.ok(s.approve(alice.cookie, request.id));
      const relationIds = added.relations.map((one: { id: string }) => one.id);
      expect(done).toMatchObject({ state: 'succeeded', result: { relationIds } });

      // 変わらなければ出さず、すべて外せば「なし」と分かるようにする
      expect(await shown(await askFor(added.version, 2))).toEqual([]);
      const emptied = await change(added.version, { remove: relationIds });
      expect(await shown(await askFor(emptied.version, 2))).toEqual([
        { field: 'relations', value: null, detail: null },
      ]);
    });

    it('実行するときの検査だけが終わっても、見つかった文字列が同じなら実行する', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const { id: noteId } = await closedNote(s, alice);
      const input = { id: noteId, visibility: 'public', publishedRevision: 1 };
      const { id } = await s.ok(s.ask(alice.ai, 'notes.changeVisibility', input));
      s.scan.complete = false;
      const { seen, secrets } = await s.review(alice.cookie, id);
      expect(secrets.complete).toBe(false);
      s.scan.complete = true;
      expect((await s.ok(s.approve(alice.cookie, id, seen))).request.state).toBe('succeeded');
    });

    it('公開にすると読めるようになる、以前のバージョンの文字列も見せる', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const { id: noteId, version } = await secretNote(s, alice);
      const publish = (from: number, visibility: string, publishedRevision: number | null) => {
        const body = { visibility, publishedRevision, confirmSecrets: true };
        return s.ok(s.call('POST', `/notes/${noteId}/publish`, alice.cookie, body, from));
      };
      await publish(version, 'public', null);
      const close = { visibility: 'private', publishedRevision: 1 };
      await s.ok(s.call('PUT', `/notes/${noteId}/visibility`, alice.cookie, close));
      const edited = await s.ok(
        s.call('PATCH', `/notes/${noteId}`, alice.cookie, { markdown: '消した' }, version),
      );
      const audience = { visibility: 'public' };
      const headers = { 'if-match': `"${edited.version}"` };
      const body = { visibility: 'private', publishedRevision: 1, audience };
      const asked = await s.ok(
        s.ask(alice.ai, 'notes.publish', { params: { id: noteId }, headers, body }),
      );
      const { secrets } = await s.review(alice.cookie, asked.id);
      expect(secrets.findings).toEqual([expect.objectContaining({ revision: 1 })]);
      const { publishedRevision } = await publish(edited.version, 'private', 1);
      const open = { id: noteId, visibility: 'public', publishedRevision };
      const widen = await s.ok(s.ask(alice.ai, 'notes.changeVisibility', open));
      expect((await s.review(alice.cookie, widen.id)).secrets.findings).toEqual([
        expect.objectContaining({ revision: 1 }),
      ]);
    });

    it('見せる相手が増えない変更では、秘密情報を挙げない', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const { id: noteId } = await closedNote(s, alice);
      const input = { id: noteId, visibility: 'private', publishedRevision: 1 };
      const { id } = await s.ok(s.ask(alice.ai, 'notes.changeVisibility', input));
      expect((await s.review(alice.cookie, id)).secrets).toBeNull();
      // もう読める人だけを指定しても、増えない
      await s.user('bob');
      const listed = { visibility: 'restricted', readers: [], publishedRevision: 1 };
      await s.ok(s.call('PUT', `/notes/${noteId}/visibility`, alice.cookie, listed));
      const bob = { id: noteId, handle: 'bob', publishedRevision: 1 };
      const add = async () => s.ok(s.ask(alice.ai, 'notes.addReader', bob));
      const first = (await add()).id;
      const { seen, secrets } = await s.review(alice.cookie, first);
      expect(secrets.findings).toHaveLength(1);
      expect((await s.ok(s.approve(alice.cookie, first, seen))).request.state).toBe('succeeded');
      expect((await s.review(alice.cookie, (await add()).id)).secrets).toBeNull();
    });
  });

  describe('公開範囲の変更で本人に見せるもの', () => {
    const addCoEditor = (s: Setup, { cookie }: Person, id: string, handle: string) =>
      s.ok(s.call('PUT', `/notes/${id}/co-editors/${handle}`, cookie, {}));

    /** bob が共同編集者の、公開中のノート */
    const sharedNote = async (s: Setup, alice: Person) => {
      const id = await publishNote(s, alice, '公開した題');
      await addCoEditor(s, alice, id, 'bob');
      return id;
    };

    it('非公開にすると外れる共同編集者を見せ、確かめたあとに増えていれば実行しない', async () => {
      const s = setup();
      const alice = await s.user('alice');
      await s.user('bob');
      await s.user('carol');
      const noteId = await sharedNote(s, alice);
      const input = { id: noteId, visibility: 'private', publishedRevision: 1 };
      const { id } = await s.ok(s.ask(alice.ai, 'notes.changeVisibility', input));
      const { target, seen } = await s.review(alice.cookie, id);
      expect(target.slice(1)).toEqual([expect.objectContaining({ field: 'removedCoEditor' })]);
      expect(target[1].detail).toBe('@bob');
      await addCoEditor(s, alice, noteId, 'carol');
      expect(await s.refused(s.approve(alice.cookie, id, seen))).toEqual([
        409,
        'REQUEST_TARGET_CHANGED',
      ]);
      expect((await s.ok(s.approve(alice.cookie, id))).request.state).toBe('succeeded');
    });

    it('新しく読めるようになる、公開中の版の題とページを見せる', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const noteId = await publishNote(s, alice, '公開した題');
      const { version } = await s.ok(s.call('GET', `/notes/${noteId}/draft`, alice.cookie));
      await s.ok(
        s.call('PATCH', `/notes/${noteId}`, alice.cookie, { title: '下書きの題' }, version),
      );
      const input = { id: noteId, visibility: 'private', publishedRevision: 1 };
      const { id } = await s.ok(s.ask(alice.ai, 'notes.changeVisibility', input));
      expect((await s.review(alice.cookie, id)).target).toEqual([
        {
          field: 'note',
          value: '公開した題',
          detail: noteId,
          page: `/notes/${noteId}/revisions/1`,
        },
      ]);
    });

    it('読める人を省いて「指定した人だけ」のままにするときは、いまの人がなくなるようには見せない', async () => {
      const s = setup();
      const alice = await s.user('alice');
      await s.user('bob');
      const noteId = await publishNote(s, alice, '公開した題');
      const listed = { visibility: 'restricted', readers: ['bob'], publishedRevision: 1 };
      await s.ok(s.call('PUT', `/notes/${noteId}/visibility`, alice.cookie, listed));
      const input = { id: noteId, visibility: 'restricted', publishedRevision: 1 };
      const { id } = await s.ok(s.ask(alice.ai, 'notes.changeVisibility', input));
      expect((await s.review(alice.cookie, id)).current).toEqual({ visibility: 'restricted' });
      const { request } = await s.ok(s.approve(alice.cookie, id));
      expect(request.result.readers).toEqual([expect.objectContaining({ handle: 'bob' })]);
    });
  });

  it('1 つのトークンの依頼が多すぎれば断る', async () => {
    const s = setup();
    const { ai } = await s.user('alice');
    for (let i = 0; i < OPERATION_REQUESTS_PER_TOKEN; i++) {
      await s.ok(s.ask(ai, 'me.tokens.writes', { tokenId: `t-${i}` }));
    }
    expect(await s.refused(s.ask(ai, 'me.tokens.writes', { tokenId: 't' }))).toEqual([
      429,
      'TOO_MANY_OPERATION_REQUESTS',
    ]);
  });

  it('まとめて戻すとき、変更しないノートと公開し直すノートも、確かめる画面と結果で知らせる', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const published = await publishNote(s, alice, '公開した');
    const edited = await createNote(s, alice, '本人が直した');
    const mine = { markdown: '本人の分' };
    await s.ok(s.call('PATCH', `/notes/${edited.id}`, alice.cookie, mine, edited.version));
    const input = { tokenId: alice.tokenId, since: null };
    const { id } = await s.ok(s.ask(alice.ai, 'me.tokens.revert', input));
    const { target } = await s.review(alice.cookie, id);
    expect(
      target.map(({ field, value }: { field: string; value: string }) => [field, value]),
    ).toEqual([
      ['token', 'エージェント'],
      ['trashedNote', '公開した'],
      ['keptNote', '本人が直した'],
    ]);
    const { request } = await s.ok(s.approve(alice.cookie, id));
    expect(request.result.notes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: published, action: 'trash' }),
        expect.objectContaining({ id: edited.id, action: 'keep' }),
      ]),
    );
  });

  it('選んだノートが空なら、全件ではなく何も戻さない', async () => {
    const s = setup();
    const alice = await s.user('alice');
    await createNote(s, alice, '残す');
    const input = { tokenId: alice.tokenId, since: null, selected: [] };
    const { id } = await s.ok(s.ask(alice.ai, 'me.tokens.revert', input));
    expect((await s.review(alice.cookie, id)).target[1]).toEqual({
      field: 'restoredNote',
      value: null,
      detail: null,
    });
    expect((await s.ok(s.approve(alice.cookie, id))).request.result).toEqual({ notes: [] });
  });

  it('対象がもうなければ、確かめる画面で分かる。競合した操作は、理由と一緒に「できなかった」になる', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const input = await trashNote(s, alice, '消す');
    const stale = { ...input, headers: { 'if-match': '"99"' } };
    const conflicted = await s.ok(s.ask(alice.ai, 'notes.purge', stale));
    const done = await s.ok(s.approve(alice.cookie, conflicted.id));
    expect(done.request).toMatchObject({ state: 'failed', error: { code: 'CONFLICT' } });
    const gone = await s.ok(s.ask(alice.ai, 'notes.purge', input));
    const { seen } = await s.review(alice.cookie, gone.id);
    const trashGeneration = Number(input.headers['if-match'].slice(1, -1));
    await s.ok(
      s.call('POST', `/notes/${input.params.id}/restore`, alice.cookie, { trashGeneration }),
    );
    expect(await s.review(alice.cookie, gone.id)).toMatchObject({
      target: [],
      seen: null,
      error: { code: 'NOT_FOUND' },
    });
    // 確かめたあとになくなったら、実行していないと伝え、依頼は待っているままにする
    expect(await s.refused(s.approve(alice.cookie, gone.id, seen))).toEqual([
      409,
      'REQUEST_TARGET_CHANGED',
    ]);
    expect((await s.read(alice.ai, gone.id)).state).toBe('pending');
  });
});
