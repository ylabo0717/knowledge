import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { PostgresApiTokenRepository } from '@knowledge/adapters';
import { contract } from '@knowledge/contract';
import { createDb } from '@knowledge/db';
import { setupLogger } from '@knowledge/logger';
import { OpenAPIGenerator } from '@orpc/openapi';
import { traverseContractProcedures } from '@orpc/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AppDeps, createApp } from './app.js';
import { SESSION_COOKIE } from './authenticate.js';

/** ここで確かめる要求は依存に触れない。触れたら 500 になって分かるよう、呼ばれたら失敗する依存を渡す */
const untouched = (): never => {
  throw new Error('この要求では依存を使わない');
};

describe('API', () => {
  // ログインの Cookie で認証する PUT・PATCH・DELETE と JSON の要求は、ほかのサイトからはブラウザーの事前確認が断る前提で、CSRF を確かめていない
  it.each(['/api/v1/health', '/api/v1/me', '/files/x/a.png', '/mcp'])(
    '%s を、ほかのサイトのスクリプトに許さない（CORS）',
    async (path) => {
      const app = createApp(deps);
      const headers = {
        origin: 'https://evil.example',
        'access-control-request-method': 'PUT',
        'access-control-request-headers': 'content-type',
      };
      for (const method of ['OPTIONS', 'GET']) {
        const res = await app.request(path, { method, headers });
        const allowed = [...res.headers.keys()].filter((name) => name.startsWith('access-control'));
        expect(allowed).toEqual([]);
      }
    },
  );

  it.each([
    ['GET', '/html/a/b'],
    ['POST', '/html/a'],
    ['GET', '/nothing'],
  ])(
    '当たる経路のない %s %s を並べて送っても、互いに待ち続けずに 404 を返す',
    async (method, path) => {
      const app = createApp(deps);
      const all = await Promise.all(
        Array.from({ length: 12 }, () => app.request(path, { method })),
      );
      expect(new Set(all.map(({ status }) => status))).toEqual(new Set([404]));
    },
  );

  it.each([
    ['/api/v1/me', { cookie: `${SESSION_COOKIE}=alice` }],
    ['/files/x/a.png', { cookie: `${SESSION_COOKIE}=alice` }],
    ['/html/x', { cookie: `${SESSION_COOKIE}=alice`, 'sec-fetch-dest': 'iframe' }],
    ['/mcp', { authorization: 'Bearer alice' }],
  ])(
    '%s へ同じログインかトークンで並べて送った要求は、6 件ずつ進める',
    async (path, headers: Record<string, string>) => {
      // 認証で止め、そこまで進んだ数を数える
      const reached: (() => void)[] = [];
      const findBySecret = () => new Promise<null>((resolve) => reached.push(() => resolve(null)));
      const app = createApp({
        ...deps,
        clock: { now: () => new Date(0) },
        sessions: { ...deps.sessions, findBySecret },
        tokens: { ...deps.tokens, findBySecret },
      });
      const settle = () => new Promise((resolve) => setImmediate(resolve));
      const all = Array.from({ length: 8 }, () => app.request(path, { headers }));
      await settle();
      expect(reached).toHaveLength(6);
      while (reached.length > 0) {
        for (const release of reached.splice(0)) release();
        await settle();
      }
      await Promise.all(all);
    },
  );

  const deps: AppDeps = {
    notes: {
      create: untouched,
      findById: untouched,
      findDraft: untouched,
      findDraftHead: untouched,
      list: untouched,
      listIds: untouched,
      findSummaries: untouched,
      findOwnedIds: untouched,
      listPublicAfter: untouched,
      listTaskNotes: untouched,
      listOwnDraftsAfter: untouched,
      findPublishedBodies: untouched,
      countTags: untouched,
      latestPublicLink: untouched,
      listAuthors: untouched,
      resolveLinks: untouched,
      listBacklinks: untouched,
      listOutgoingLinks: untouched,
      listRelations: untouched,
      listMentions: untouched,
      findPublishedByTitles: untouched,
      findLinkPreviews: untouched,
      findRevisionNumbers: untouched,
      hasSharedNotes: untouched,
      countBacklinks: untouched,
      listPublished: untouched,
      countHumanRevisionsByDay: untouched,
      listRevisions: untouched,
      findRevision: untouched,
      sharedPublishedRevisions: untouched,
      isPublishedRevision: untouched,
      isAttachmentListedFor: untouched,
      listTokenWrites: untouched,
      update: untouched,
      listOpenSessions: untouched,
      closeSession: untouched,
      publish: untouched,
      changeAccess: untouched,
      transferPreview: untouched,
      transferNotes: untouched,
      listTrash: untouched,
      draftBodyStarts: untouched,
      listDrafts: untouched,
      listOwnRestricted: untouched,
      countOwn: untouched,
      setPinned: untouched,
      setRelationHidden: untouched,
      setAcceptsComments: untouched,
      findSuccessorStep: untouched,
      setStatus: untouched,
      purgeTrashed: untouched,
      purgeTrashedNote: untouched,
      usedAttachmentIds: untouched,
      listAttachmentWriters: untouched,
      listWriters: untouched,
      listChanges: untouched,
      latestChangeSeq: untouched,
      latestChangeSeqs: untouched,
    },
    attachments: {
      create: untouched,
      findEdit: untouched,
      editSourcesAmong: untouched,
      findById: untouched,
      contentCounts: untouched,
      listPendingContents: untouched,
      postponeContent: untouched,
      saveContent: untouched,
      findUploaded: untouched,
      uploadedBytes: untouched,
      usage: untouched,
      findContent: untouched,
      findText: untouched,
      listPendingPreviews: untouched,
      postponePreview: untouched,
      countContentFailure: untouched,
      countPreviewFailure: untouched,
      savePreview: untouched,
      findPreview: untouched,
      listPendingSmallImages: untouched,
      saveSmallImage: untouched,
      findSmallImage: untouched,
      listIds: untouched,
      recordUsage: untouched,
      deleteUnused: untouched,
      usesStorageKey: untouched,
    },
    storage: { put: untouched, get: untouched, head: untouched, delete: untouched },
    storageCleanups: { reserve: untouched, claimDue: untouched, release: untouched },
    search: {
      upsert: untouched,
      remove: untouched,
      upsertAttachment: untouched,
      removeAttachment: untouched,
      search: untouched,
      findByErrorCode: untouched,
    },
    outbox: { status: untouched, retry: untouched, oldestDueAt: untouched },
    jobs: { lastCompletedAt: untouched },
    feed: { add: untouched, list: untouched },
    linkCards: { listForNote: untouched },
    likes: {
      add: untouched,
      remove: untouched,
      count: untouched,
      countMany: untouched,
      countReceived: untouched,
      removeAll: untouched,
    },
    bookmarks: {
      add: untouched,
      remove: untouched,
      has: untouched,
      hasMany: untouched,
      review: untouched,
      findMany: untouched,
      noteIdsOf: untouched,
      list: untouched,
      taskMarks: untouched,
      changeTaskMarks: untouched,
      removeAll: untouched,
    },
    books: {
      resumeChapters: untouched,
      create: untouched,
      findByIdempotencyKey: untouched,
      findById: untouched,
      list: untouched,
      update: untouched,
      delete: untouched,
    },
    manual: { replaceAll: untouched, list: untouched, find: untouched },
    follows: {
      add: untouched,
      remove: untouched,
      list: untouched,
      findAudience: untouched,
      mutesNote: untouched,
      removeNote: untouched,
      newsPosition: untouched,
      advanceNews: untouched,
    },
    comments: {
      add: untouched,
      findByIdempotencyKey: untouched,
      findById: untouched,
      findMany: untouched,
      findHeads: untouched,
      listPlaces: untouched,
      versionOf: untouched,
      listHtmlWithLinkCards: untouched,
      noteIdsUsingAttachment: untouched,
      usedAttachmentIds: untouched,
      edit: untouched,
      softDelete: untouched,
      noteIdsCommentedBy: untouched,
      countMany: untouched,
      countHumanByDay: untouched,
      like: untouched,
      unlike: untouched,
      likesOf: untouched,
      removeAll: untouched,
    },
    suggestions: {
      create: untouched,
      close: untouched,
      find: untouched,
      findStatuses: untouched,
      listOpen: untouched,
      countOpenTexts: untouched,
      countOpenByPeerReview: untouched,
      listClosed: untouched,
      removeAll: untouched,
    },
    reviews: {
      start: untouched,
      findLatest: untouched,
      cancel: untouched,
      findBySecret: untouched,
      finish: untouched,
      deleteExpired: untouched,
      removeAll: untouched,
    },
    peerReviews: {
      create: untouched,
      settle: untouched,
      suggest: untouched,
      find: untouched,
      findManuscript: untouched,
      listForNote: untouched,
      listReceived: untouched,
      listReceivedInNote: untouched,
      listSharing: untouched,
      usedAttachmentIds: untouched,
      removeAll: untouched,
    },
    notifications: {
      add: untouched,
      listNotifiedLinks: untouched,
      listNotified: async () => [],
      listPending: untouched,
      listPendingLikes: untouched,
      findPending: untouched,
      postpone: untouched,
      expirePending: untouched,
      deletePublished: untouched,
      finish: untouched,
      list: untouched,
      markSeen: untouched,
      markRead: untouched,
      markKeyRead: untouched,
    },
    views: {
      record: untouched,
      markRead: untouched,
      markAllRead: untouched,
      undoReadAll: untouched,
      readNoteIds: untouched,
      openedNoteIds: untouched,
      deleteBefore: untouched,
      removeAll: untouched,
      changeOwner: untouched,
      rollup: untouched,
      ownerDailyTotals: untouched,
      noteTotals: untouched,
      periodTotals: untouched,
      listReadNotes: untouched,
    },
    usage: { record: untouched },
    usageStats: {
      rollup: untouched,
      deleteActiveDaysBefore: untouched,
      activeRange: untouched,
      firstEventDay: untouched,
      firstSharedDay: untouched,
      firstVisitDay: untouched,
      actors: untouched,
      visitors: untouched,
      visitCounts: untouched,
      activeUsers: untouched,
      publishers: untouched,
      overlaps: untouched,
      questCounts: untouched,
      searches: untouched,
      viewingSeconds: untouched,
      stumbles: untouched,
      featureDays: untouched,
      publishChecks: untouched,
      publishedNotes: untouched,
      totals: untouched,
      entrances: untouched,
      registrations: untouched,
      activeDays: untouched,
      activeMonths: untouched,
      publishedMonths: untouched,
      content: untouched,
      readCounts: untouched,
      tally: untouched,
      stumbled: untouched,
      firstReactions: untouched,
    },
    tokens: {
      findBySecret: untouched,
      create: untouched,
      listActive: untouched,
      listRevoked: untouched,
      findName: untouched,
      revoke: untouched,
      markUsed: untouched,
      createUploadSecret: untouched,
      findByUploadSecret: untouched,
      createDownloadSecret: untouched,
      findByDownloadSecret: untouched,
      deleteExpiredUrlSecrets: untouched,
    },
    operationRequests: {
      create: untouched,
      find: untouched,
      listWaiting: untouched,
      cancel: untouched,
      start: untouched,
      finish: untouched,
      deleteCreatedBefore: untouched,
    },
    users: {
      signIn: untouched,
      findByEmail: untouched,
      accessGeneration: untouched,
      hasDisabledIn: untouched,
      startedAt: untouched,
      findBySsoIdentity: untouched,
      findById: untouched,
      findByHandle: untouched,
      findActiveByHandles: untouched,
      findByHandles: untouched,
      searchActive: untouched,
      updateProfile: untouched,
      setAvatar: untouched,
      usesStorageKey: untouched,
      setRole: untouched,
      setDisabled: untouched,
      revokeAccess: untouched,
      approve: untouched,
      reject: untouched,
      listActiveMailChoices: untouched,
      activeAdminContacts: untouched,
      list: untouched,
    },
    auditLogs: { add: untouched, list: untouched },
    webhooks: {
      list: untouched,
      create: untouched,
      rotateSecret: untouched,
      delete: untouched,
      retry: untouched,
    },
    siteSettings: { get: untouched, update: untouched },
    adminEmails: new Set<string>(),
    settingGroups: { get: untouched, update: untouched },
    loginEnv: {},
    loginCodes: {
      issue: untouched,
      find: untouched,
      consume: untouched,
      issueLink: untouched,
      findLink: untouched,
      consumeLink: untouched,
      deleteExpired: untouched,
    },
    mailer: { send: untouched },
    mailServer: {
      env: null,
      sender: { send: untouched },
      cipher: { seal: untouched, open: untouched },
    },
    ssoServer: {
      env: null,
      connector: { connect: untouched, check: untouched },
      cipher: { seal: untouched, open: untouched },
    },
    semanticIndex: {
      reserve: untouched,
      pending: untouched,
      release: untouched,
      begin: untouched,
      postpone: untouched,
      fail: untouched,
      retry: untouched,
      replace: untouched,
      remove: untouched,
      pendingAttachment: untouched,
      replaceAttachment: untouched,
      failAttachment: untouched,
      beginAttachment: untouched,
      postponeAttachment: untouched,
      beginGeneration: untouched,
      initialBuild: untouched,
      finishGeneration: untouched,
      generationBuiltAt: untouched,
      status: untouched,
      search: untouched,
    },
    outbound: { allows: untouched },
    embeddingServer: {
      env: null,
      connector: { connect: untouched, check: untouched, checkModel: untouched },
    },
    sessions: {
      create: untouched,
      findBySecret: untouched,
      deleteBySecret: untouched,
      deleteExpired: untouched,
    },
    loginAttempts: {
      hit: untouched,
      undo: untouched,
      clear: untouched,
      deleteExpired: untouched,
    },
    ids: { newId: untouched },
    clock: { now: untouched },
    webReaderSecret: 'untouched',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown: { render: untouched, textBlocks: untouched },
    secrets: { scan: untouched },
  };
  const app = createApp(deps);

  it('GET /api/v1/health が ok を返す', async () => {
    const res = await app.request('/api/v1/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  describe('OpenAPI の仕様書', () => {
    interface Operation {
      parameters?: { name: string; in: string; required?: boolean }[];
      requestBody?: { content: Record<string, unknown> };
      security?: Record<string, string[]>[];
    }
    const readDocument = async () => {
      const doc = (await (await app.request('/api/v1/openapi.json')).json()) as {
        paths: Record<string, Record<string, Operation>>;
        components: { securitySchemes: Record<string, unknown> };
      };
      const operations = new Map<string, Operation>(
        Object.entries(doc.paths).flatMap(([path, methods]) =>
          Object.entries(methods).map(
            ([method, operation]) => [`${method.toUpperCase()} ${path}`, operation] as const,
          ),
        ),
      );
      /** 条件に合う操作の「メソッド パス」。並びは問わないので名前の順にする */
      const namesOf = (matches: (operation: Operation) => boolean) =>
        [...operations].flatMap(([name, operation]) => (matches(operation) ? [name] : [])).sort();
      return { ...doc, operations, namesOf };
    };

    it('契約の操作のうち画面サーバーか書き手の PC のプログラムだけが使うものを除いたすべてと、手続きでない Markdown・ZIP・一時 URL の操作を載せる', async () => {
      const routes: string[] = [];
      traverseContractProcedures({ path: [], router: contract }, ({ contract: procedure }) => {
        const { method, path } = procedure['~orpc'].route;
        routes.push(`${method} ${path}`);
      });
      const internal = [
        'GET /internal/notes/{id}/html',
        'GET /reviews/{reviewId}/manuscript',
        'POST /reviews/{reviewId}/result',
      ];
      expect(routes).toEqual(expect.arrayContaining(internal));

      const { namesOf } = await readDocument();
      expect(namesOf(() => true)).toEqual(
        [
          ...routes.filter((route) => !internal.includes(route)),
          'GET /downloads/{secret}',
          'GET /notes/{id}.md',
          'GET /notes.zip',
          'POST /me/notes.zip',
        ].sort(),
      );
    });

    it('自分の書き出しはフォーム、ファイルは multipart/form-data、ほかの本文は application/json だけを示す', async () => {
      const { namesOf } = await readDocument();
      const accepting = (mediaType: string) =>
        namesOf(({ requestBody }) => Object.keys(requestBody?.content ?? {}).includes(mediaType));
      const withBody = namesOf(({ requestBody }) => requestBody !== undefined);
      const files = ['POST /attachments', 'POST /attachments/uploads/{secret}', 'PUT /me/avatar'];
      expect(accepting('multipart/form-data')).toEqual(files);
      expect(accepting('application/x-www-form-urlencoded')).toEqual(['POST /me/notes.zip']);
      expect(accepting('application/json')).toEqual(
        withBody.filter((name) => !files.includes(name) && name !== 'POST /me/notes.zip'),
      );
    });

    it('ノートと、下書きへの修正提案とレビュー、原稿の確認の依頼、本、コメント、アイコンの対象の操作だけが If-Match を受け取り、必須と示す', async () => {
      const { operations, namesOf } = await readDocument();
      const names = [
        'DELETE /books/{id}',
        'DELETE /comments/{id}',
        'DELETE /me/avatar',
        'DELETE /notes/{id}',
        'DELETE /trash/{id}',
        'PATCH /books/{id}',
        'PATCH /notes/{id}',
        'PATCH /notes/{id}/draft/relations',
        'PATCH /notes/{id}/draft/section',
        'POST /notes/{id}/edit-suggestions',
        'POST /notes/{id}/edit-suggestions/{suggestionId}/apply',
        'POST /notes/{id}/peer-reviews',
        'POST /notes/{id}/publish',
        'POST /notes/{id}/relation-suggestions',
        'POST /notes/{id}/reviews',
        'POST /notes/{id}/revisions/{number}/restore',
        'PUT /me/avatar',
      ];
      const ifMatch = ({ parameters }: Operation) =>
        parameters?.find((p) => p.in === 'header' && p.name === 'if-match');
      expect(namesOf((operation) => ifMatch(operation) !== undefined)).toEqual(names);
      for (const name of names) {
        expect(ifMatch(operations.get(name) ?? {})?.required).toBe(true);
      }
    });

    it('認証の要らない操作と、トークンではできない操作を見分けられる', async () => {
      const { operations, namesOf, components } = await readDocument();
      expect(components.securitySchemes).toMatchObject({
        bearerAuth: { type: 'http', scheme: 'bearer' },
        sessionCookie: { type: 'apiKey', in: 'cookie', name: '__Host-knowledge-session' },
      });
      expect(namesOf(({ security }) => security?.length === 0)).toEqual([
        'GET /auth/methods',
        'GET /downloads/{secret}',
        'GET /health',
        'GET /health/ready',
        'GET /usage-records',
        'POST /attachments/uploads/{secret}',
        'POST /auth/code',
        'POST /auth/login',
        'POST /auth/login-link',
        'POST /auth/logout',
      ]);
      const securityIs = (expected: Record<string, string[]>[]) =>
        namesOf(({ security }) => JSON.stringify(security) === JSON.stringify(expected));
      expect(securityIs([{ sessionCookie: [] }])).toEqual([
        'DELETE /me/avatar',
        'DELETE /me/read-batches/{batchId}',
        'DELETE /me/tokens/{tokenId}',
        'DELETE /trash/{id}',
        'GET /announcement',
        'GET /attachments/{id}/editing',
        'GET /books/{id}/reads',
        'GET /me/recent-readers',
        'GET /me/tokens',
        'GET /me/tokens/{tokenId}/writes',
        'GET /me/unread-count',
        'GET /notes/{id}/link-cards',
        'GET /notes/{id}/reader-suggestions',
        'GET /notes/{id}/review',
        'GET /notes/{id}/task-marks',
        'GET /operation-requests',
        'GET /operation-requests/{id}/review',
        'PATCH /me',
        'PATCH /notes/{id}/task-marks',
        'POST /me/notes.zip',
        'POST /me/tokens',
        'POST /me/tokens/{tokenId}/revert',
        'POST /notes/{id}/duplicate',
        'POST /notes/{id}/edit-suggestions/{suggestionId}/apply',
        'POST /notes/{id}/edit-suggestions/{suggestionId}/close',
        'POST /notes/{id}/peer-reviews',
        'POST /notes/{id}/peer-reviews/{reviewId}/cancel',
        'POST /notes/{id}/reader-suggestions',
        'POST /notes/{id}/reader-suggestions/{suggestionId}/withdraw',
        'POST /notes/{id}/reviews',
        'POST /notes/{id}/reviews/{reviewId}/cancel',
        'POST /notes/{id}/takeover',
        'POST /notes/{id}/views',
        'POST /operation-requests/{id}/approve',
        'POST /peer-reviews/{reviewId}/confirm',
        'POST /usage-events',
        'POST /users/match',
        'POST /users/names',
        'PUT /me/avatar',
        'PUT /me/picked-notes',
        'PUT /me/read-batches/{batchId}',
      ]);
      const under = (group: RegExp) =>
        [...operations.keys()].filter((name) => group.test(name)).toSorted();
      expect(securityIs([{ sessionCookie: ['admin'] }])).toEqual(
        under(/ \/admin\/|^GET \/notes\.zip$/),
      );
      expect(securityIs([{ bearerAuth: ['usage:read'] }, { sessionCookie: ['admin'] }])).toEqual(
        under(/ \/usage\//),
      );
      expect(securityIs([{ bearerAuth: [] }, { sessionCookie: [] }])).toEqual(['GET /me']);
      expect(securityIs([{ bearerAuth: ['notes:draft'] }])).toEqual([
        'POST /attachments/upload-urls',
      ]);
      expect(securityIs([{ bearerAuth: ['notes:suggest'] }])).toEqual([
        'POST /notes/{id}/edit-suggestions',
        'POST /notes/{id}/edit-suggestions/{suggestionId}/withdraw',
        'POST /notes/{id}/relation-suggestions',
      ]);
      expect(securityIs([{ bearerAuth: ['notes:read'] }])).toEqual([
        'POST /download-urls',
        'POST /operation-requests',
      ]);
    });

    it('トークンに要るスコープを、読む操作は notes:read、下書きを書く操作は notes:draft、ほかの書く操作は notes:write と示す', async () => {
      const { operations } = await readDocument();
      const security = (name: string) => operations.get(name)?.security;
      for (const name of ['GET /notes/{id}', 'GET /notes/{id}.md', 'GET /search']) {
        expect(security(name)).toEqual([{ bearerAuth: ['notes:read'] }, { sessionCookie: [] }]);
      }
      for (const name of ['PATCH /notes/{id}', 'POST /attachments', 'POST /preview']) {
        expect(security(name)).toEqual([{ bearerAuth: ['notes:draft'] }, { sessionCookie: [] }]);
      }
      for (const name of ['POST /notes/{id}/publish', 'DELETE /notes/{id}']) {
        expect(security(name)).toEqual([{ bearerAuth: ['notes:write'] }, { sessionCookie: [] }]);
      }
    });
  });

  describe('要求の記録', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    it.each([
      ['手続き', '/api/v1/notes/0198-secret?format=html', '/api/v1/notes/{id}'],
      ['手続きでない経路', '/api/v1/notes/0198-secret.md', '/api/v1/notes/:file{[^/]+\\.md}'],
      ['公開ノートの書き出し', '/api/v1/notes.zip?from=secret', '/api/v1/notes.zip'],
      ['投稿された HTML', '/html/0198-secret', '/html/:id'],
      ['ない経路', '/api/v1/no-such-path/secret', '/api/v1/*'],
    ])('%s の要求を、値を入れない経路の型で書く', async (_kind, path, route) => {
      vi.stubEnv('NODE_ENV', 'production');
      setupLogger({ contextLocalStorage: new AsyncLocalStorage() });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      const res = await app.request(path);

      expect(info).toHaveBeenCalledTimes(1);
      const line = String(info.mock.calls[0]?.[0]);
      expect(JSON.parse(line).properties).toMatchObject({
        method: 'GET',
        route,
        status: res.status,
      });
      expect(line).not.toContain('secret');
      expect(res.headers.get('x-request-id')).not.toBeNull();
    });
  });

  describe('GET /api/v1/health/ready', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    const now = new Date('2026-12-24T10:00:00.000+09:00');
    /** ストレージ・イベントの配信・ジョブ処理が動いている状態 */
    const running: AppDeps = {
      ...deps,
      storage: { ...deps.storage, get: async () => null },
      outbox: { ...deps.outbox, oldestDueAt: async () => null },
      jobs: { lastCompletedAt: async () => now },
      clock: { now: () => now },
    };

    it('すべて動いていれば 200 で ok を返す', async () => {
      const res = await createApp(running).request('/api/v1/health/ready');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: 'ok' });
    });

    it('使えない部分があれば 503 を返す。どこが使えないかは応答に出さず、ログに書く', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      setupLogger({ contextLocalStorage: new AsyncLocalStorage() });
      vi.spyOn(console, 'info').mockImplementation(() => {});
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const get = () => Promise.reject(new Error('connect ECONNREFUSED versitygw'));

      const res = await createApp({ ...running, storage: { ...running.storage, get } }).request(
        '/api/v1/health/ready',
      );

      expect(res.status).toBe(503);
      const body = await res.text();
      expect(JSON.parse(body)).toMatchObject({ status: 503, code: 'NOT_READY' });
      expect(body).not.toMatch(/storage|versitygw/);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(consoleError.mock.calls[0]?.[0])).properties).toMatchObject({
        part: 'storage',
        error: { message: 'connect ECONNREFUSED versitygw' },
      });
    });
  });

  it('応答にセキュリティヘッダーを付ける', async () => {
    const res = await app.request('/api/v1/health');
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('本文が 1MiB を超えるリクエストは 413 で断る', async () => {
    const body = JSON.stringify({ title: 't', markdown: 'a'.repeat(1024 * 1024) });
    const res = await app.request('/api/v1/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(res.status).toBe(413);
  });

  // Node のサーバーは、読まれなかった本文を自分で読み捨てて、同じ接続で次の要求を受ける。本文のストリームに触れると
  // 読み捨てられずに接続が切れ、同じ接続に来たほかの人の要求が失敗する
  it.each([
    ['大きすぎる本文', '/api/v1/notes', 1024 * 1024 + 1, {}, 413],
    ['ない操作への本文', '/api/v1/no-such-path', 300 * 1024, {}, 404],
    [
      'ほかのサイトのフォームの本文',
      '/api/v1/notes',
      300 * 1024,
      { 'content-type': 'text/plain', origin: 'https://evil.example.com' },
      403,
    ],
  ])('長さの分かる%sは、本文に触れずに断る', async (_, path, length, headers, status) => {
    const request = new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': `${length}`, ...headers },
    });
    let touched = false;
    Object.defineProperty(request, 'body', {
      get: () => {
        touched = true;
        return new ReadableStream();
      },
    });
    const res = await app.request(request);
    expect(res.status).toBe(status);
    expect(touched).toBe(false);
    expect(res.headers.get('connection')).toBeNull();
  });

  it('長さの分からない大きすぎる本文は、途中まで読んで断るので、接続を使い回させない', async () => {
    const res = await app.request('/api/v1/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'a'.repeat(1024 * 1024 + 1),
    });
    expect(res.status).toBe(413);
    expect(res.headers.get('connection')).toBe('close');
  });

  it('1MiB 以内の本文は通す', async () => {
    const res = await app.request('/api/v1/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 't', markdown: 'a'.repeat(1000 * 1000) }),
    });
    // 本文の上限で止まらず、トークンの確認まで届いた
    expect(res.status).toBe(401);
  });

  describe('エラーは RFC 9457 の problem+json で返す', () => {
    const expectProblem = async (res: Response, status: number, code: string) => {
      expect(res.status).toBe(status);
      expect(res.headers.get('content-type')).toBe('application/problem+json');
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ type: 'about:blank', status, code });
      expect(typeof body.title).toBe('string');
      return body;
    };

    it('入力の検証に失敗したとき', async () => {
      await expectProblem(await app.request('/api/v1/notes/x?format=pdf'), 400, 'BAD_REQUEST');
    });

    it('存在しないパス', async () => {
      await expectProblem(await app.request('/api/v1/no-such-path'), 404, 'NOT_FOUND');
    });

    it('本文が大きすぎるとき', async () => {
      const res = await app.request('/api/v1/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'a'.repeat(1024 * 1024 + 1),
      });
      await expectProblem(res, 413, 'PAYLOAD_TOO_LARGE');
    });

    describe('手続きの中で起きた想定外のエラー', () => {
      // 回数の制限が手続きより先に時計を読むので、手続きまで届くように渡す
      const clock = { now: () => new Date(0) };

      afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
      });

      it('500 で返し、中身は応答に出さずに記録する', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        setupLogger();
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

        // トークンを確かめようとして、呼ばれたら失敗する依存に触れる
        const res = await createApp({ ...deps, clock }).request('/api/v1/notes/x', {
          headers: { authorization: 'Bearer s' },
        });
        const body = await expectProblem(res, 500, 'INTERNAL_SERVER_ERROR');
        expect(JSON.stringify(body)).not.toContain('依存を使わない');
        expect(consoleError).toHaveBeenCalledTimes(1);
        expect(JSON.parse(String(consoleError.mock.calls[0]?.[0]))).toMatchObject({
          level: 'ERROR',
          logger: 'api',
          message: '想定外のエラー',
        });
      });

      it('DB の失敗の記録に、SQL の引数を書かない', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        setupLogger();
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        // 接続を受け付けない宛先なので、トークンを探す SQL が失敗する
        const { db, close } = createDb('postgres://knowledge@127.0.0.1:1/knowledge');
        const tokens = new PostgresApiTokenRepository(db);

        const res = await createApp({ ...deps, tokens, clock }).request('/api/v1/notes/x', {
          headers: { authorization: 'Bearer knw_secret' },
        });
        await close();

        await expectProblem(res, 500, 'INTERNAL_SERVER_ERROR');
        const line = String(consoleError.mock.calls[0]?.[0]);
        expect(line).toContain('Failed query: select');
        expect(line).toContain('ECONNREFUSED');
        expect(line).not.toContain(createHash('sha256').update('knw_secret').digest('hex'));
      });

      it('契約に沿って投げたエラーは記録しない', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        setupLogger();
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

        await expectProblem(await app.request('/api/v1/notes/x'), 401, 'UNAUTHORIZED');
        expect(consoleError).not.toHaveBeenCalled();
      });
    });

    it('OpenAPI の仕様書は、同時に何度求められても 1 度だけ作る', async () => {
      const generate = vi.spyOn(OpenAPIGenerator.prototype, 'generate');
      const fresh = createApp(deps);
      const request = async () => (await fresh.request('/api/v1/openapi.json')).text();
      const first = await Promise.all([request(), request()]);
      const all = [...first, await request()];
      expect(generate).toHaveBeenCalledOnce();
      generate.mockRestore();
      expect(new Set(all).size).toBe(1);
      expect(JSON.parse(all[0] ?? '')).toHaveProperty('openapi');
    });

    it('OpenAPI の仕様書を作れなければ 500 を返し、次の要求で作り直す', async () => {
      const generate = vi
        .spyOn(OpenAPIGenerator.prototype, 'generate')
        .mockRejectedValueOnce(new Error('作れない'));
      const fresh = createApp(deps);
      const statusOf = async () => (await fresh.request('/api/v1/openapi.json')).status;
      expect([await statusOf(), await statusOf()]).toEqual([500, 200]);
      generate.mockRestore();
    });

    it('OpenAPI の仕様書でもエラーの形を problem+json として示す', async () => {
      const res = await app.request('/api/v1/openapi.json');
      const doc = (await res.json()) as {
        paths: Record<string, Record<string, { responses: Record<string, { content: object }> }>>;
      };
      const notFound = doc.paths['/notes/{id}']?.get?.responses['404'];
      expect(Object.keys(notFound?.content ?? {})).toEqual(['application/problem+json']);
    });

    it('OpenAPI の仕様書で、ノートの取得と作成にトークンの 401 と 403、作成の成功に 201 を示す', async () => {
      const res = await app.request('/api/v1/openapi.json');
      const doc = (await res.json()) as {
        paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
      };
      const statuses = (path: string, method: string) =>
        Object.keys(doc.paths[path]?.[method]?.responses ?? {});
      expect(statuses('/notes/{id}', 'get')).toEqual(expect.arrayContaining(['200', '401', '403']));
      expect(statuses('/notes', 'post')).toEqual(expect.arrayContaining(['201', '401', '403']));
      expect(statuses('/notes', 'post')).not.toContain('200');
    });

    it('OpenAPI の仕様書で、ファイルのアップロードに 201・413・415 を示す', async () => {
      const res = await app.request('/api/v1/openapi.json');
      const doc = (await res.json()) as {
        paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
      };
      const upload = doc.paths['/attachments']?.post;
      expect(Object.keys(upload?.responses ?? {})).toEqual(
        expect.arrayContaining(['201', '401', '403', '413', '415']),
      );
    });

    it('OpenAPI の仕様書で、ノートの更新はバージョン番号を If-Match ヘッダーで受け取り、428 と 409 を示す', async () => {
      const res = await app.request('/api/v1/openapi.json');
      const doc = (await res.json()) as {
        paths: Record<
          string,
          Record<
            string,
            {
              parameters?: { name: string; in: string }[];
              requestBody?: { content: Record<string, { schema: { properties: object } }> };
              responses: Record<string, unknown>;
            }
          >
        >;
      };
      const patch = doc.paths['/notes/{id}']?.patch;
      expect(patch?.parameters?.map(({ name, in: where }) => ({ name, in: where }))).toEqual(
        expect.arrayContaining([
          { name: 'id', in: 'path' },
          { name: 'if-match', in: 'header' },
        ]),
      );
      expect(
        Object.keys(patch?.requestBody?.content['application/json']?.schema.properties ?? {}),
      ).toEqual(['title', 'tags', 'emoji', 'aiGenerated', 'markdown']);
      expect(Object.keys(patch?.responses ?? {})).toEqual(
        expect.arrayContaining(['200', '401', '403', '404', '409', '428']),
      );
    });
  });
});
