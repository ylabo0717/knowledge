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
import { NOTE_TAG_MAX_LENGTH, NOTE_TAGS_MAX } from '@knowledge/contract';
import type { TokenScope, UserRole } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { seenTarget } from './testing.js';

const now = new Date('2026-11-26T10:00:00+09:00');

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く */
function setup() {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const suggestions = new MemorySuggestionRepository(users, { forSuggestion: () => null });
  const app = createApp({
    notes: new MemoryNoteRepository(users),
    attachments: new MemoryAttachmentRepository(),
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
    reviews: new MemoryReviewRepository(users, { forSuggestion: () => null }, suggestions),
    peerReviews: new MemoryPeerReviewRepository(
      users,
      new MemoryNoteRepository(users),
      suggestions,
    ),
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
    loginEnv: {},
    sessions: new MemorySessionRepository(users),
    loginAttempts: new MemoryLoginAttemptRepository(),
    ids: uuidV7Ids,
    clock: { now: () => now },
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown) => ({
        html: `<p>${markdown}</p>`,
        links: [],
        headings: [],
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
      }),
    },
    // 秘密情報の検知は notes.test.ts で確かめる
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  /** ユーザーを作り、そのユーザーのトークン（Authorization ヘッダーの値）を返す */
  const token = (
    handle: string,
    { role = 'member', scopes = ['notes:write'] }: { role?: UserRole; scopes?: TokenScope[] } = {},
  ) => {
    const userId = users.insert({ handle, displayName: `${handle} さん`, role });
    const secret = `secret-${crypto.randomUUID()}`;
    tokens.insert({ secret, userId, scopes, expiresAt: null, revokedAt: null });
    return `Bearer ${secret}`;
  };

  /** body を渡すと JSON の POST、渡さなければ GET */
  const request = (path: string, authorization?: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(authorization === undefined ? {} : { authorization }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** ノートを作り、その ID を返す。公開するまではタグがほかの人に見えない */
  const draft = async (authorization: string, body: object) => {
    const res = await request('/notes', authorization, body);
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };

  /** ノートを作って公開し、その ID を返す */
  const published = async (authorization: string, body: object) => {
    const id = await draft(authorization, body);
    const res = await app.request(`/api/v1/notes/${id}/publish`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json', 'if-match': '0' },
      body: await seenTarget(app, id, {
        authorization,
        'content-type': 'application/json',
        'if-match': '0',
      }),
    });
    expect(res.status).toBe(200);
    return id;
  };

  const tagsFor = async (authorization: string) => {
    const res = await request('/tags', authorization);
    expect(res.status).toBe(200);
    return await res.json();
  };

  return { token, request, draft, published, tagsFor };
}

const expectProblem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(await res.json()).toMatchObject({ type: 'about:blank', status, code });
};

describe('GET /tags', () => {
  it('タグを、付いているノートの数とともに、数の多い順（同じなら名前の順）に返す', async () => {
    const s = setup();
    const alice = s.token('alice');
    await s.published(alice, { tags: ['設計', 'db'] });
    await s.published(alice, { tags: ['設計'] });
    await s.published(alice, { tags: ['運用'] });

    expect(await s.tagsFor(alice)).toEqual({
      tags: [
        { name: '設計', count: 2 },
        { name: 'db', count: 1 },
        { name: '運用', count: 1 },
      ],
    });
  });

  it('公開ノートと自分の非公開ノートを数え、他人の非公開ノートは管理者のトークンでも数えない。公開していない下書きのタグは数えない', async () => {
    const s = setup();
    const alice = s.token('alice');
    const bob = s.token('bob');
    const admin = s.token('admin', { role: 'admin', scopes: ['notes:read'] });
    await s.published(alice, { tags: ['共有'] });
    await s.published(alice, { tags: ['共有', '人事'], visibility: 'private' });
    await s.published(bob, { tags: ['共有'] });
    await s.draft(alice, { tags: ['下書き'] });

    expect(await s.tagsFor(alice)).toEqual({
      tags: [
        { name: '共有', count: 3 },
        { name: '人事', count: 1 },
      ],
    });
    expect(await s.tagsFor(bob)).toEqual({ tags: [{ name: '共有', count: 2 }] });
    expect(await s.tagsFor(admin)).toEqual({ tags: [{ name: '共有', count: 2 }] });
  });

  it('author を付けると、その人が書いた読めるノートだけを数える', async () => {
    const s = setup();
    const alice = s.token('alice');
    const bob = s.token('bob');
    await s.published(alice, { tags: ['共有'] });
    await s.published(bob, { tags: ['共有', '運用'] });
    await s.published(bob, { tags: ['人事'], visibility: 'private' });
    const res = await s.request('/tags?author=bob', alice);
    expect(await res.json()).toEqual({
      tags: [
        { name: '共有', count: 1 },
        { name: '運用', count: 1 },
      ],
    });
  });

  it('大文字と小文字だけが違うタグは、ノートには書いた表記のまま返し、GET /tags では 1 つに数えていちばん多い表記にする。GET /notes の tag は表記の違いを区別しない', async () => {
    const s = setup();
    const alice = s.token('alice');
    const ids = [
      await s.published(alice, { tags: ['github copilot'] }),
      await s.published(alice, { tags: ['ＧｉｔＨｕｂ　Copilot'] }),
      await s.published(alice, { tags: ['  GitHub  Copilot\n', 'GITHUB COPILOT'] }),
    ];

    expect(await s.tagsFor(alice)).toEqual({ tags: [{ name: 'GitHub Copilot', count: 3 }] });
    const res = await s.request(`/notes?tag=${encodeURIComponent('Github　copilot')}`, alice);
    const { notes } = (await res.json()) as { notes: { id: string; tags: string[] }[] };
    expect(new Map(notes.map((n) => [n.id, n.tags]))).toEqual(
      new Map([
        [ids[0], ['github copilot']],
        [ids[1], ['GitHub Copilot']],
        [ids[2], ['GitHub Copilot']],
      ]),
    );
  });

  it('記号を含むタグも、書いた表記のまま返し、そのまま絞り込める', async () => {
    const s = setup();
    const alice = s.token('alice');
    const tags = ['C++', 'C#', '100%', 'CI/CD', 'なぜ?', 'a&b=c', 'R & D'];
    const id = await s.published(alice, { tags });
    await s.published(alice, { tags: ['C'] });
    for (const tag of tags) {
      const res = await s.request(`/notes?${new URLSearchParams({ tag })}`, alice);
      const { notes } = (await res.json()) as { notes: { id: string; tags: string[] }[] };
      expect(notes, tag).toMatchObject([{ id, tags }]);
    }
  });

  it('ほかの人の非公開ノートと下書きにだけある表記は、読めない人の一覧に出さない', async () => {
    const s = setup();
    const alice = s.token('alice');
    const bob = s.token('bob');
    await s.published(alice, { tags: ['llm'] });
    for (let i = 0; i < 2; i++) {
      await s.published(bob, { tags: ['LLM'], visibility: 'private' });
      await s.draft(bob, { tags: ['Llm'] });
    }
    expect(await s.tagsFor(alice)).toEqual({ tags: [{ name: 'llm', count: 1 }] });
    expect(await s.tagsFor(bob)).toEqual({ tags: [{ name: 'LLM', count: 3 }] });
  });

  it('本文の #語 はタグにしない。タグはノートの tags で付ける', async () => {
    const s = setup();
    const alice = s.token('alice');
    await s.published(alice, { markdown: '本文の #見出しではない #語', tags: ['付けたタグ'] });
    expect(await s.tagsFor(alice)).toEqual({ tags: [{ name: '付けたタグ', count: 1 }] });
  });

  it('空のタグ、長すぎるタグ、多すぎるタグ、「.」と「..」は 400 で、ノートを作らない。表記をそろえるとそうなるタグも同じ', async () => {
    const s = setup();
    const alice = s.token('alice');
    for (const tags of [
      ['  '],
      ['\u0000\n\t'],
      // 絵文字が途中で切れた文字は保存できない
      ['a\ud83d'],
      ['あ'.repeat(NOTE_TAG_MAX_LENGTH + 1)],
      // NFKC でそろえると 1 文字が 4 文字（株式会社）になる
      ['\u337f'.repeat(NOTE_TAG_MAX_LENGTH / 2)],
      Array.from({ length: NOTE_TAGS_MAX + 1 }, (_, i) => `t${i}`),
      // URL の区間にすると消えて、タグのページを開けない。全角と 2 点リーダーも、そろえると . と .. になる
      ['.'],
      ['..'],
      ['．'],
      ['‥'],
    ]) {
      await expectProblem(await s.request('/notes', alice, { tags }), 400, 'BAD_REQUEST');
    }
    const res = await s.request('/notes', alice);
    expect(((await res.json()) as { notes: unknown[] }).notes).toEqual([]);
    expect((await s.request('/notes', alice, { tags: ['...', '.net', 'a..'] })).status).toBe(201);
  });

  it('1 つのノートに 16 個までタグを付けて保存できる', async () => {
    const s = setup();
    const tags = Array.from({ length: 16 }, (_, i) => `t${i}`);
    const res = await s.request('/notes', s.token('alice'), { tags });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { tags: string[] }).tags).toEqual(tags);
  });

  it('改行・タブ・制御文字は空白 1 つにして保存し、保存したタグはそのまま送り返しても断られず、変わらない', async () => {
    const s = setup();
    const alice = s.token('alice');
    // 前後の空白は長さに数えない。NFKC でそろえると途中や先頭に空白が入る文字もある
    const sent = [
      ` ${'あ'.repeat(NOTE_TAG_MAX_LENGTH)} `,
      'a\u00a8b',
      '\uffe3',
      'İ',
      'ΟΔΟΣ',
      'GitHub\r\n\tCopilot',
      'a\u0000\u0001b',
    ];
    const tagsOf = async (tags: string[]) => {
      const res = await s.request('/notes', alice, { tags });
      expect(res.status).toBe(201);
      return ((await res.json()) as { tags: string[] }).tags;
    };
    const saved = await tagsOf(sent);
    expect(saved).toHaveLength(sent.length);
    expect(saved.slice(-2)).toEqual(['GitHub Copilot', 'a b']);
    expect(await tagsOf(saved)).toEqual(saved);
  });

  it('トークンがなければ 401、スコープのないトークンは 403。読み取りだけのトークンで読め、タグがなければ空', async () => {
    const s = setup();
    const res = await s.request('/tags');
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(res, 401, 'UNAUTHORIZED');
    await expectProblem(
      await s.request('/tags', s.token('alice', { scopes: [] })),
      403,
      'FORBIDDEN',
    );
    expect(await s.tagsFor(s.token('bob', { scopes: ['notes:read'] }))).toEqual({ tags: [] });
  });
});

describe('GET /tags のキャッシュ', () => {
  it('自分の非公開ノートも数えた読む人ごとの数なので、共有のキャッシュに残させない', async () => {
    const s = setup();
    const res = await s.request('/tags', s.token('alice'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});
