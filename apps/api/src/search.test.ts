import { AsyncLocalStorage } from 'node:async_hooks';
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
  MemorySemanticIndex,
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
  deliverEvents,
  EMBEDDING_QUERY_PREFIX,
  type Embedder,
  type EmbeddingModel,
  embedPendingAttachments,
  embedPendingNotes,
  INITIAL_SITE_SETTINGS,
  type NoteOwner,
  type TokenScope,
  type UserRole,
} from '@knowledge/core';
import { setupLogger } from '@knowledge/logger';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { seenTarget, trashDraft } from './testing.js';

const now = new Date('2026-11-26T10:00:00+09:00');

interface Result {
  status: string;
  id: string;
  title: string;
  url: string;
  revision: number;
  excerpt: string;
  excerpts?: string[];
  heading?: { depth: number; text: string; anchor: string };
  attachments?: { id: string; filename: string; url: string; excerpt: string }[];
  matchedIn: 'body' | 'sections' | 'source' | 'title' | 'pdf' | 'semantic';
  coverage: 'title' | 'section' | 'titleAndSection' | 'sections' | 'source' | 'pdf' | 'semantic';
  foundBy?: 'fulltext' | 'semantic' | 'both';
}

interface Page {
  results: Result[];
  nextCursor: string | null;
  paraphrases: { from: string; to: string; q: string }[];
  attachmentSearch?: 'searched' | 'failed';
  semanticSearch?: 'searched' | 'skipped' | 'unavailable';
  highlights: string[];
  hasIdentifierTerms: boolean;
}

/**
 * テスト用の埋め込みの話題と、話題ごとの語。埋め込みは話題ごとの語の数（と、どの話題の語もない文字のための 1 つの次元）を次元にして
 * L2 正規化する。同じ話題の語が多い文字ほど近く、話題の違う文字とどの話題の語もない文字は遠い（類似度が意味検索の下限 TOPIC_MIN_SIMILARITY より小さい）
 */
const TOPICS = [
  ['二重', '重複', '再実行'],
  ['カレー', '料理', '鍋'],
  ['給与', '振り込み'],
  ['山田花子', '生まれ'],
  ['アップロード', '容量'],
  ['サンプルDB'],
] as const;

function topicVector(text: string): number[] {
  const counts = TOPICS.map((words) =>
    words.reduce((count, word) => count + text.split(word).length - 1, 0),
  );
  const vector = [...counts, counts.every((count) => count === 0) ? 1 : 0.01];
  const norm = Math.hypot(...vector);
  return vector.map((x) => x / norm);
}

const topicModel: EmbeddingModel = { name: 'topic', revision: '1', dimensions: TOPICS.length + 1 };

/** topicVector の意味検索の類似度の下限。同じ話題の語を含む節は超え、話題の違う節は下回る */
const TOPIC_MIN_SIMILARITY = 0.3;

/**
 * メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く。
 * 索引はジョブ処理がアウトボックスのイベントを配って作るので、テストでは deliver で同じ配信を動かす。
 * 意味検索の節も、ジョブ処理と同じ埋め込みの処理（embed）で、話題の語で埋め込む Embedder（topicVector）を使って作る。
 * semanticSearch が false なら、意味検索の設定がない API にする
 */
function setup({ semanticSearch = true }: { semanticSearch?: boolean } = {}) {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const notes = new MemoryNoteRepository(users);
  const search = new MemorySearchIndex(users);
  const feed = new MemoryFeedRepository();
  const likes = new MemoryLikeRepository();
  const bookmarks = new MemoryBookmarkRepository();
  const books = new MemoryBookRepository(users);
  const follows = new MemoryFollowRepository(users);
  const comments = new MemoryCommentRepository(users);
  const suggestions = new MemorySuggestionRepository(users, notes);
  const reviews = new MemoryReviewRepository(users, notes, suggestions);
  const peerReviews = new MemoryPeerReviewRepository(users, notes, suggestions);
  const views = new MemoryNoteViewRepository();
  // PDF を読めたイベントも、ノートのイベントと同じ列に記録して配る
  const attachments = new MemoryAttachmentRepository(notes.events, users.storageCleanups);
  const outbox = new MemoryEventOutbox(notes.events);
  const siteSettings = new MemorySiteSettingsRepository(users);
  const semantic = new MemorySemanticIndex(search);
  /** 埋め込みに渡した入力（呼んだ回ごと）。stopEmbedder で止めると失敗し、setModel でモデル（世代）を替える */
  const embedded: string[][] = [];
  let embedderDown = false;
  /** この文字を含む入力だけ、埋め込みに失敗する。null ならどれも失敗しない */
  let rejected: string | null = null;
  let model = topicModel;
  const embedder: Embedder = {
    get model() {
      return model;
    },
    embed: async (inputs) => {
      embedded.push(inputs);
      if (embedderDown) throw new Error('推論サーバーが止まっている');
      if (inputs.some((input) => rejected !== null && input.includes(rejected))) {
        throw new Error('この入力は埋め込めない');
      }
      return inputs.map(topicVector);
    },
  };
  /** いまの時刻。setNow で進める */
  let current = now;
  const sessions = new MemorySessionRepository(users);
  const app = createApp({
    notes,
    attachments,
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    search,
    outbox,
    jobs: { lastCompletedAt: async () => null },
    feed,
    linkCards: new MemoryLinkCardRepository(),
    likes,
    bookmarks,
    books,
    manual: new MemoryManualRepository(),
    follows,
    comments,
    suggestions,
    reviews,
    peerReviews,
    notifications: new MemoryNotificationRepository(),
    views,
    usage: new MemoryUsageEventRepository(),
    usageStats: new MemoryUsageStatsRepository(),
    tokens,
    operationRequests: new MemoryOperationRequestRepository(tokens),
    loginCodes: new MemoryLoginCodeRepository(),
    mailer: new MemoryMailer(),
    mailServer: memoryMailServer(),
    ssoServer: memorySsoServer(),
    users,
    auditLogs: new MemoryAuditLogRepository(users),
    webhooks: new MemoryWebhookRepository(users),
    siteSettings,
    adminEmails: new Set<string>(),
    settingGroups: new MemorySettingGroupRepository(users),
    loginEnv: {},
    sessions,
    loginAttempts: new MemoryLoginAttemptRepository(),
    ids: uuidV7Ids,
    clock: { now: () => current },
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown) => ({
        html: `<p>${markdown}</p>`,
        links: [],
        // 本物（packages/markdown）と同じく、最上位の見出しの深さ・文字と原文で始まる位置を取り出す。アンカーは文字のまま
        headings: [...markdown.matchAll(/^(#{1,6}) (.+)$/gm)].map((m) => ({
          depth: m[1]?.length ?? 0,
          text: m[2] ?? '',
          anchor: m[2] ?? '',
          offset: m.index,
        })),
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
      }),
    },
    // 秘密情報の検知は notes.test.ts で確かめる
    secrets: { scan: async () => ({ findings: [], complete: true }) },
    ...memorySemanticSearch({
      index: semantic,
      ...(semanticSearch && { embedder, minSimilarity: TOPIC_MIN_SIMILARITY }),
    }),
  });
  const setNow = (minute: number) => {
    current = new Date(now.getTime() + minute * 60_000);
  };
  /** いまの時刻を、日時の文字列（ISO 8601）の時刻にする */
  const setAt = (iso: string) => {
    current = new Date(iso);
  };

  /** ジョブ処理の配信と同じく、たまったイベントを配って索引を作り直す */
  const deliver = () =>
    deliverEvents({
      outbox,
      notes,
      attachments,
      search,
      semantic,
      feed,
      likes,
      bookmarks,
      follows,
      comments,
      suggestions,
      reviews,
      peerReviews,
      views,
      // 外のサイトのリンクのカードの予約は、この API の応答に使わない（ページはジョブ処理が読む）
      linkCards: { replaceNote: async () => {} },
      webOrigin: 'https://knowledge.example.com',
      notifications: new MemoryNotificationRepository(),
      users,
      ids: uuidV7Ids,
      clock: { now: () => current },
    });

  /** ジョブ処理の 1 回分。予約したノートの埋め込みを作る */
  const embedOnce = () =>
    embedPendingNotes({ notes, semantic, embedder, clock: { now: () => current } });
  /** いま作れる埋め込みを、ノートのあとに添付ファイルもすべて作る（初めは世代を作り始め、初期構築の対象が尽きたら作り終える） */
  const embed = async () => {
    while ((await embedOnce()).embedded > 0);
    await embedPendingAttachments({ semantic, embedder, clock: { now: () => current } });
  };
  /** 検索語を埋め込んだ回数（ノートの節の埋め込みは数えない） */
  const queryEmbeds = () =>
    embedded.filter((inputs) => inputs.every((input) => input.startsWith(EMBEDDING_QUERY_PREFIX)))
      .length;

  /** ユーザーを作り、そのユーザーのトークン（Authorization ヘッダーの値）を返す関数を添える */
  const user = (handle: string, { role = 'member' }: { role?: UserRole } = {}) => {
    const displayName = `${handle} さん`;
    const id = users.insert({ handle, displayName, role });
    const owner: NoteOwner = { id, handle, displayName, disabled: false };
    const token = (scopes: TokenScope[] = ['notes:write']) => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId: id, scopes, expiresAt: null, revokedAt: null });
      return `Bearer ${secret}`;
    };
    const cookie = async () =>
      `__Host-knowledge-session=${await sessions.create({ userId: id, expiresAt: new Date(now.getTime() + 7 * 86_400_000) })}`;
    return { owner, token, cookie };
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

  /** If-Match を付けた PATCH */
  const patch = (path: string, authorization: string, ifMatch: string, body: unknown) =>
    app.request(`/api/v1${path}`, {
      method: 'PATCH',
      headers: { authorization, 'content-type': 'application/json', 'if-match': ifMatch },
      body: JSON.stringify(body),
    });

  /** If-Match を付けた「公開する」 */
  const publish = async (id: string, authorization: string, ifMatch: string) =>
    app.request(`/api/v1/notes/${id}/publish`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json', 'if-match': ifMatch },
      body: await seenTarget(app, id, {
        authorization,
        'content-type': 'application/json',
        'if-match': ifMatch,
      }),
    });

  /** ノートを作って（トークンからなので AI の版 1 ができる）公開し、その ID を返す */
  const createNote = async (authorization: string, body: object) => {
    const res = await request('/notes', authorization, body);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect((await publish(id, authorization, '0')).status).toBe(200);
    return id;
  };

  const searchFor = async (query: Record<string, string>, authorization: string) => {
    const res = await request(`/search?${new URLSearchParams(query)}`, authorization);
    expect(res.status).toBe(200);
    return (await res.json()) as Page;
  };

  /** 公開範囲の変更 */
  const putVisibility = async (id: string, authorization: string, visibility: string) => {
    const { publishedRevision } = JSON.parse(await seenTarget(app, id, { authorization }));
    return app.request(`/api/v1/notes/${id}/visibility`, {
      method: 'PUT',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ visibility, publishedRevision }),
    });
  };

  /** ゴミ箱へ移す */
  const trash = (id: string, authorization: string) => trashDraft(app, id, { authorization });

  /** PDF をアップロードし、ジョブ処理が読んだ結果（text が null なら読めなかった、undefined ならまだ読んでいない）を記録する */
  const uploadPdf = async (authorization: string, filename: string, text?: string | null) => {
    const form = new FormData();
    form.append('file', new File(['%PDF-1.7\n'], filename, { type: 'application/pdf' }));
    const res = await app.request('/api/v1/attachments', {
      method: 'POST',
      headers: { authorization },
      body: form,
    });
    expect(res.status).toBe(201);
    const file = (await res.json()) as { id: string; url: string };
    if (text !== undefined) {
      await attachments.saveContent(
        file.id,
        text === null
          ? { status: 'unreadable' }
          : {
              status: 'read',
              text,
              pdf: {
                pageCount: 1,
                cover: {
                  storageKey: `attachment-variants/${file.id}/pdf-cover.webp`,
                  contentType: 'image/webp',
                  width: 480,
                  height: 679,
                },
              },
            },
        current,
      );
    }
    return { ...file, link: `[${filename}](${file.url})` };
  };

  /** ブックマークする */
  const bookmark = async (id: string, authorization: string) => {
    const res = await app.request(`/api/v1/notes/${id}/bookmark`, {
      method: 'PUT',
      headers: { authorization },
    });
    expect(res.status).toBe(200);
  };

  /** ブックマークを外す */
  const unbookmark = async (id: string, authorization: string) => {
    const res = await app.request(`/api/v1/notes/${id}/bookmark`, {
      method: 'DELETE',
      headers: { authorization },
    });
    expect(res.status).toBe(200);
  };

  /** 全体設定の言い換えの辞書を書く（管理画面の保存と同じ。管理の API は admin.test.ts で確かめる） */
  const setParaphrases = async (searchParaphrases: string[][]) =>
    siteSettings.update({ ...INITIAL_SITE_SETTINGS, searchParaphrases }, await siteSettings.get(), {
      actorId: null,
      action: 'settings.changed',
      targetId: null,
      detail: null,
      at: now,
    });

  return {
    search,
    embed,
    queryEmbeds,
    stopEmbedder: (down = true) => {
      embedderDown = down;
    },
    semantic,
    setModel: (next: EmbeddingModel) => {
      model = next;
    },
    rejectEmbeddingOf: (text: string) => {
      rejected = text;
    },
    embedOnce,
    embedded,
    setParaphrases,
    attachments,
    uploadPdf,
    user,
    request,
    patch,
    publish,
    createNote,
    searchFor,
    deliver,
    setNow,
    setAt,
    app,
    putVisibility,
    trash,
    bookmark,
    unbookmark,
  };
}

const idsOf = (page: Page) => page.results.map((r) => r.id);

const expectProblem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(await res.json()).toMatchObject({ type: 'about:blank', status, code });
};

describe('GET /search', () => {
  it('題か本文に含むノートを、一覧と同じ見出しに URL・版の番号・本文の抜粋を付けて返す', async () => {
    const s = setup();
    const alice = s.user('alice');
    const token = alice.token();
    const id = await s.createNote(token, {
      title: '検索の設計',
      tags: ['設計'],
      aiGenerated: true,
      markdown: '# 方針\n\npg_bigm で日本語の全文検索をする',
    });
    await s.createNote(token, { title: '別の話', markdown: '関係のない本文' });
    await s.deliver();

    expect(await s.searchFor({ q: '全文検索' }, token)).toEqual({
      results: [
        {
          id,
          published: true,
          title: '検索の設計',
          number: 1,
          tags: ['設計'],
          emoji: null,
          aiGenerated: true,
          author: alice.owner,
          visibility: 'public',
          status: 'normal',
          createdByType: 'agent',
          lastEditedByType: 'agent',
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
          likeCount: 0,
          commentCount: 0,
          url: `/notes/${id}`,
          revision: 1,
          excerpt: '方針 pg_bigm で日本語の全文検索をする',
          heading: { depth: 1, text: '方針', anchor: '方針' },
          matchedIn: 'body',
          coverage: 'section',
        },
      ],
      nextCursor: null,
      paraphrases: [],
      highlights: ['全文検索'],
      hasIdentifierTerms: false,
    });
  });

  it('本文に一致したら一致したところを含む節の見出しを添え、題だけ・最初の見出しより前・見出しのない本文での一致には添えない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const id = await s.createNote(token, {
      title: '取込エラーの切り分け',
      markdown:
        '取込が止まったとき\n\n# 原因\n\nE104 は装置ID\n\n## 装置IDを4桁に戻す\n\n設定の画面で戻す',
    });
    const plain = await s.createNote(token, { title: 'メモ', markdown: '設定の画面で戻す' });
    await s.deliver();

    const page = await s.searchFor({ q: '設定の画面' }, token);
    expect(page.results.map((r) => [r.id, r.heading])).toEqual([
      [plain, undefined],
      [id, { depth: 2, text: '装置IDを4桁に戻す', anchor: '装置IDを4桁に戻す' }],
    ]);
    // 題だけの一致と、冒頭（最初の見出しより前）の一致は、どちらも節を添えないが matchedIn で分かる
    const [byTitle] = (await s.searchFor({ q: '切り分け' }, token)).results;
    expect(byTitle).not.toHaveProperty('heading');
    expect(byTitle).toMatchObject({
      matchedIn: 'title',
      excerpt: expect.stringMatching(/^取込が/),
    });
    const [atTop] = (await s.searchFor({ q: '止まった' }, token)).results;
    expect(atTop).not.toHaveProperty('heading');
    expect(atTop).toMatchObject({ matchedIn: 'body' });
  });

  it('抜粋と節の見出しは同じ一致したところから作る。リンクの行き先にだけ一致したら節を添えず、原文だけで一致したと返す', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const recovery = await s.createNote(token, {
      title: '取込の復旧',
      markdown: [
        '## 過去資料',
        '[リンク](https://example.invalid/docs/E104)',
        '補足。'.repeat(44),
        '## 復旧手順',
        'E104 の場合は、元データを確認してください。',
      ].join('\n'),
    });
    const linkOnly = await s.createNote(token, {
      title: '資料の置き場',
      markdown: '## 一覧\n\n[資料](https://example.invalid/docs/E104)',
    });
    await s.deliver();

    const { results } = await s.searchFor({ q: 'E104' }, token);
    const byId = new Map(results.map((r) => [r.id, r]));
    expect(byId.size).toBe(2);
    const found = byId.get(recovery);
    expect(found).toMatchObject({ matchedIn: 'body', heading: { anchor: '復旧手順' } });
    expect(found?.excerpt).toContain('復旧手順 E104 の場合は、元データを確認してください。');
    expect(found?.excerpt).not.toContain('example.invalid');
    const source = byId.get(linkOnly);
    expect(source).toMatchObject({ matchedIn: 'source' });
    expect(source).not.toHaveProperty('heading');
    expect(source?.excerpt).toContain('example.invalid/docs/E104');
  });

  it('公開し直して索引が前の版のままでも、節の見出しは公開中の版のものを添える', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const id = await s.createNote(token, { title: '待機', markdown: '## 30秒待つ\n\n待機時間' });
    await s.deliver();
    expect(
      (await s.patch(`/notes/${id}`, token, '0', { markdown: '## 60秒待つ\n\n待機時間' })).status,
    ).toBe(200);
    expect((await s.publish(id, token, '1')).status).toBe(200);

    // 配る前なので、索引は版 1 の本文と見出しのまま
    const [result] = (await s.searchFor({ q: '待機時間' }, token)).results;
    expect(result).toMatchObject({ revision: 2, heading: { anchor: '60秒待つ' } });
  });

  /** 語が題と節に分かれている記事。「CSV」は題に、「先頭ゼロ」は「E104 の原因と対処」の節にある */
  const csvArticle = {
    title: '測定CSVの取込エラーを切り分ける',
    markdown: [
      '取り込めないときは、エラーの番号から原因を切り分ける。',
      '',
      '## E103 の原因と対処',
      '',
      '列の数が合わないときは、見出しの行を確かめる。',
      '',
      '## E104 の原因と対処',
      '',
      '先頭ゼロが落ちた場合、装置IDの「0012」が「12」に変わります。',
    ].join('\n'),
  };

  it('match=all は、空白（全角の空白も）で区切った語がどれも題か本文にあるノートを、語の順によらず返す。省くか literal なら q をそのまま含むノートだけ', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const csv = await s.createNote(token, csvArticle);
    const anonymize = await s.createNote(token, {
      title: 'CSVのサンプルデータを匿名化する',
      markdown: '個人名と装置IDを置き換える',
    });
    await s.deliver();

    /** 連続一致の語（q 全体）の印の正規表現。空白の並びはどの長さの空白にも一致させる */
    const LITERAL: Record<string, string> = {
      'CSV 先頭ゼロ': String.raw`CSV\s+先頭ゼロ`,
      'CSV　先頭ゼロ': String.raw`CSV\s+先頭ゼロ`,
      '先頭ゼロ　 csv': String.raw`先頭ゼロ\s+csv`,
    };
    for (const q of ['CSV 先頭ゼロ', 'CSV　先頭ゼロ', '先頭ゼロ　 csv']) {
      const page = await s.searchFor({ q, match: 'all' }, token);
      expect(page.results).toEqual([
        expect.objectContaining({
          id: csv,
          heading: { depth: 2, text: 'E104 の原因と対処', anchor: 'E104 の原因と対処' },
          matchedIn: 'body',
          excerpt: expect.stringContaining('先頭ゼロが落ちた場合'),
        }),
      ]);
      expect(await s.searchFor({ q }, token)).toEqual({
        results: [],
        nextCursor: null,
        paraphrases: [],
        highlights: [LITERAL[q]],
        hasIdentifierTerms: false,
      });
      expect(await s.searchFor({ q, match: 'literal' }, token)).toEqual({
        results: [],
        nextCursor: null,
        paraphrases: [],
        highlights: [LITERAL[q]],
        hasIdentifierTerms: false,
      });
    }
    expect(idsOf(await s.searchFor({ q: '匿名化 CSV', match: 'all' }, token))).toEqual([anonymize]);
    expect(idsOf(await s.searchFor({ q: '先頭ゼロ', match: 'literal' }, token))).toEqual([csv]);
  });

  it('記号を含む語（C++・ERR_42・50%）と、英字の大文字と小文字・日本語の 1 文字は、全語でも連続一致でも前と同じく探す', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const underscore = await s.createNote(token, {
      title: 'ERR_42 の対処',
      markdown: 'C++ のビルドで達成率が 50% のとき',
    });
    const other = await s.createNote(token, {
      title: 'ERRX42 の対処',
      markdown: 'C のビルドで達成率が 500 のとき',
    });
    await s.deliver();

    for (const match of ['all', 'literal']) {
      expect(idsOf(await s.searchFor({ q: 'err_42', match }, token))).toEqual([underscore]);
      expect(idsOf(await s.searchFor({ q: 'c++', match }, token))).toEqual([underscore]);
      expect(idsOf(await s.searchFor({ q: '50%', match }, token))).toEqual([underscore]);
      expect(idsOf(await s.searchFor({ q: '率', match }, token)).toSorted()).toEqual(
        [underscore, other].toSorted(),
      );
    }
    expect(idsOf(await s.searchFor({ q: 'ERR_42 C++ 50%', match: 'all' }, token))).toEqual([
      underscore,
    ]);
  });

  it('match=all で、題にない語が本文の別々の節に散れば、節を決めず（heading なし）、matchedIn: sections と節ごとの抜粋（excerpts）を返す', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const csv = await s.createNote(token, csvArticle);
    await s.deliver();

    const [result] = (await s.searchFor({ q: '見出しの行 装置ID', match: 'all' }, token)).results;
    expect(result).toMatchObject({
      id: csv,
      matchedIn: 'sections',
      excerpts: [
        expect.stringContaining('見出しの行を確かめる'),
        expect.stringContaining('装置IDの「0012」'),
      ],
    });
    expect(result?.excerpt).toBe(result?.excerpts?.[0]);
    expect(result).not.toHaveProperty('heading');
    // 1 つの節にそろえば、excerpts は添えない
    const [same] = (await s.searchFor({ q: '装置ID 先頭ゼロ', match: 'all' }, token)).results;
    expect(same).toMatchObject({ matchedIn: 'body', heading: { anchor: 'E104 の原因と対処' } });
    expect(same).not.toHaveProperty('excerpts');
  });

  it('match=all でも、索引が前の版のままのノートは、公開中の版の題と本文にどの語もあるかを確かめ直す', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const id = await s.createNote(token, csvArticle);
    await s.deliver();
    const markdown = csvArticle.markdown.replace('先頭ゼロが落ちた場合、', '');
    expect((await s.patch(`/notes/${id}`, token, '0', { markdown })).status).toBe(200);
    expect((await s.publish(id, token, '1')).status).toBe(200);

    // 配る前なので、索引は「先頭ゼロ」を含む版 1 のまま
    expect(idsOf(await s.searchFor({ q: 'CSV 先頭ゼロ', match: 'all' }, token))).toEqual([]);
    expect(await s.searchFor({ q: 'CSV 装置ID', match: 'all' }, token)).toMatchObject({
      results: [{ id, revision: 2, heading: { anchor: 'E104 の原因と対処' }, matchedIn: 'body' }],
    });
  });

  it('索引は公開のイベントを配ってから作るので、配る前のノートは出ない。下書きは探さず、公開し直して配ったあとは新しい内容で探す', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const id = await s.createNote(token, { title: '手順', markdown: '古い手順' });
    expect(await s.searchFor({ q: '手順' }, token)).toEqual({
      results: [],
      nextCursor: null,
      paraphrases: [],
      highlights: ['手順'],
      hasIdentifierTerms: false,
    });

    await s.deliver();
    expect(idsOf(await s.searchFor({ q: '古い' }, token))).toEqual([id]);

    s.setNow(1);
    // トークンからの更新なので、AI の版 2 ができる。公開するまでは下書き
    expect((await s.patch(`/notes/${id}`, token, '0', { markdown: '新しい手順' })).status).toBe(
      200,
    );
    await s.deliver();
    expect(idsOf(await s.searchFor({ q: '古い' }, token))).toEqual([id]);
    expect(idsOf(await s.searchFor({ q: '新しい' }, token))).toEqual([]);

    expect((await s.publish(id, token, '1')).status).toBe(200);
    await s.deliver();
    expect(idsOf(await s.searchFor({ q: '古い' }, token))).toEqual([]);
    const page = await s.searchFor({ q: '新しい' }, token);
    expect(page.results.map((r) => ({ id: r.id, revision: r.revision }))).toEqual([
      { id, revision: 2 },
    ]);
  });

  it('前後の空白を除いた q で、日本語の 1 文字や語の途中にも一致する', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const id = await s.createNote(token, { title: '案内', markdown: '社内ナレッジ共有サービス' });
    await s.deliver();
    for (const q of ['共', 'ナレッジ共', '  共有  ']) {
      expect(idsOf(await s.searchFor({ q }, token))).toEqual([id]);
    }
  });

  it('題に含むノートを先に、同じなら公開した日時の新しい順に返す', async () => {
    const s = setup();
    const token = s.user('alice').token();
    s.setNow(0);
    const titleOld = await s.createNote(token, { title: '設計メモ', markdown: '本文' });
    s.setNow(1);
    const titleNew = await s.createNote(token, { title: '設計の見直し', markdown: '本文' });
    s.setNow(2);
    const bodyOnly = await s.createNote(token, { title: 'メモ', markdown: '設計を書いた' });
    await s.deliver();
    expect(idsOf(await s.searchFor({ q: '設計' }, token))).toEqual([titleNew, titleOld, bodyOnly]);
  });

  it('公開ノートと自分の非公開ノートを返し、他人の非公開ノートは管理者のトークンでも返さない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const admin = s.user('admin', { role: 'admin' }).token(['notes:read']);
    const alicePublic = await s.createNote(alice, { title: '共有の手順' });
    const alicePrivate = await s.createNote(alice, { title: '共有の手順', visibility: 'private' });
    const bobPublic = await s.createNote(bob, { title: '共有の手順' });
    const bobPrivate = await s.createNote(bob, { title: '共有の手順', visibility: 'private' });
    await s.deliver();

    expect(idsOf(await s.searchFor({ q: '手順' }, alice)).toSorted()).toEqual(
      [alicePublic, alicePrivate, bobPublic].toSorted(),
    );
    expect(idsOf(await s.searchFor({ q: '手順' }, bob)).toSorted()).toEqual(
      [alicePublic, bobPublic, bobPrivate].toSorted(),
    );
    expect(idsOf(await s.searchFor({ q: '手順' }, admin)).toSorted()).toEqual(
      [alicePublic, bobPublic].toSorted(),
    );
  });

  it('公開範囲を変えるかゴミ箱に出し入れすると、配る前からいまの状態で絞り、配ったあとは索引もいまの状態になる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const id = await s.createNote(alice, { title: '障害の手順', markdown: '本文' });
    await s.deliver();
    const found = async (token: string) => idsOf(await s.searchFor({ q: '障害' }, token));

    // 非公開にすると、索引がまだ公開のままでもほかの人には出ず、配ったあとも本人にだけ出る
    expect((await s.putVisibility(id, alice, 'private')).status).toBe(200);
    expect(await found(bob)).toEqual([]);
    await s.deliver();
    expect(await found(bob)).toEqual([]);
    expect(await found(alice)).toEqual([id]);
    // 公開に戻しても、配るまでは索引が非公開のままなので、ほかの人には出ない
    expect((await s.putVisibility(id, alice, 'public')).status).toBe(200);
    expect(await found(bob)).toEqual([]);
    await s.deliver();
    expect(await found(bob)).toEqual([id]);

    // ゴミ箱に移すと本人にも出ず、配ると索引から外れる。戻しても、配るまでは索引にないので出ない
    expect((await s.trash(id, alice)).status).toBe(204);
    expect(await found(alice)).toEqual([]);
    await s.deliver();
    expect(await found(alice)).toEqual([]);
    expect((await s.request(`/notes/${id}/restore`, alice, { trashGeneration: 1 })).status).toBe(
      200,
    );
    expect(await found(alice)).toEqual([]);
    await s.deliver();
    expect(await found(alice)).toEqual([id]);
    expect(await found(bob)).toEqual([id]);
  });

  it('指定した人だけのノートは、指定した人の検索にだけ出る。外すと、配る前から出なくなる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const [bob, carol] = [s.user('bob').token(), s.user('carol').token()];
    const admin = s.user('admin', { role: 'admin' }).token(['notes:read']);
    const id = await s.createNote(alice, { title: '障害の手順', visibility: 'restricted' });
    const change = async (method: 'PUT' | 'DELETE') => {
      const res = await s.app.request(`/api/v1/notes/${id}/readers/bob`, {
        method,
        headers: { authorization: alice, 'content-type': 'application/json' },
        ...(method === 'PUT' && { body: JSON.stringify({ publishedRevision: 1 }) }),
      });
      expect(res.status).toBe(200);
    };
    const found = async () => {
      const pages = [bob, carol, admin].map((token) => s.searchFor({ q: '障害' }, token));
      return (await Promise.all(pages)).map(idsOf);
    };
    await change('PUT');
    await s.deliver();
    expect(await found()).toEqual([[id], [], []]);
    await change('DELETE');
    expect(await found()).toEqual([[], [], []]);
    await s.deliver();
    expect(await found()).toEqual([[], [], []]);
  });

  it('共同編集者を外すと、索引の更新前から全文・意味・ブックマークの検索に出なくなる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const content = (label: string) => ({
      title: '実行の手順',
      markdown: `${label}の重複を防ぐため、印を付けてから再実行する。`,
    });
    const id = await s.createNote(alice, { ...content('限定資料'), visibility: 'restricted' });
    const keep = await s.createNote(alice, content('公開資料'));
    const unmarked = await s.createNote(alice, content('別の資料'));
    const change = async (method: 'PUT' | 'DELETE') => {
      const res = await s.app.request(`/api/v1/notes/${id}/co-editors/bob`, {
        method,
        headers: { authorization: alice, 'content-type': 'application/json' },
        ...(method === 'PUT' && { body: '{}' }),
      });
      expect(res.status).toBe(200);
    };
    await change('PUT');
    await s.deliver();
    await s.embed();
    await s.bookmark(id, bob);
    await s.bookmark(keep, bob);

    // 同じ話題の別の語で探し、全文検索への切り替えだけで通らないようにする。
    const check = async (bookmarked: string[]) => {
      for (const scope of ['all', 'bookmarks']) {
        const ids = (scope === 'all' ? [...bookmarked, unmarked] : bookmarked).toSorted();
        const fulltext = await s.searchFor({ q: '重複', scope }, bob);
        expect(idsOf(fulltext).toSorted()).toEqual(ids);
        const hybrid = await s.searchFor({ q: '二重に処理しない', match: 'hybrid', scope }, bob);
        expect(hybrid.semanticSearch).toBe('searched');
        expect(idsOf(hybrid).toSorted()).toEqual(ids);
        expect(hybrid.results.every((r) => r.foundBy === 'semantic')).toBe(true);
        for (const page of [fulltext, hybrid]) {
          for (const result of page.results) {
            expect(result.excerpt.includes('限定資料')).toBe(result.id === id);
          }
        }
      }
    };
    await check([id, keep]);
    await change('DELETE');
    await check([keep]);
    await s.deliver();
    await s.embed();
    await check([keep]);
  });

  it('索引が古く公開のままでも、ノートのいまの状態で読めないノートは返さない', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    const aliceToken = alice.token();
    const id = await s.createNote(bob.token(), { title: '人事の手順', visibility: 'private' });
    // 非公開にしたあと、まだ配っていない状態の索引（公開のまま）を作る
    await s.search.upsert({
      readerIds: [],
      noteId: id,
      ownerId: bob.owner.id,
      visibility: 'public',
      title: '人事の手順',
      body: '',
      headings: [],
      tagKeys: [],
      revision: 1,
      updatedAt: now,
      outdated: false,
      aiGenerated: false,
      attachmentIds: [],
      errorCodes: [],
    });
    expect(await s.searchFor({ q: '人事' }, aliceToken)).toEqual({
      results: [],
      nextCursor: null,
      paraphrases: [],
      highlights: ['人事'],
      hasIdentifierTerms: false,
    });
  });

  it('author（持ち主のユーザー名）と tag で絞り込む', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const aliceDesign = await s.createNote(alice, { title: '障害の対応', tags: ['設計'] });
    const aliceOps = await s.createNote(alice, { title: '障害の対応', tags: ['運用'] });
    const bobDesign = await s.createNote(bob, { title: '障害の対応', tags: ['設計'] });
    await s.deliver();

    expect(idsOf(await s.searchFor({ q: '障害', author: 'bob' }, alice))).toEqual([bobDesign]);
    expect(idsOf(await s.searchFor({ q: '障害', tag: '設計' }, alice)).toSorted()).toEqual(
      [aliceDesign, bobDesign].toSorted(),
    );
    expect(idsOf(await s.searchFor({ q: '障害', author: 'alice', tag: '運用' }, alice))).toEqual([
      aliceOps,
    ]);
    expect(idsOf(await s.searchFor({ q: '障害', author: 'nobody' }, alice))).toEqual([]);
  });

  it('scope=bookmarks は、自分がブックマークしたノートの中だけから探す。ブックマークした順で 21 件目のノートも先頭のページで見つかり、ほかの人のブックマークは使わない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const carol = s.user('carol').token();
    const old = await s.createNote(bob, { title: '半年前の障害の振り返り' });
    const unsaved = await s.createNote(bob, { title: '障害の対応' });
    const carols = await s.createNote(bob, { title: '障害の連絡網' });
    await s.bookmark(old, alice);
    await s.bookmark(carols, carol);
    for (let i = 1; i <= 20; i++) {
      s.setNow(i);
      await s.bookmark(await s.createNote(bob, { title: `手順 ${i}` }), alice);
    }
    await s.deliver();

    // ブックマークの一覧（残した新しい順）の先頭の 20 件には出ない
    const listed = await s.request('/me/bookmarks', alice);
    const { items } = (await listed.json()) as { items: { note: { id: string } }[] };
    expect(items.map((i) => i.note.id)).not.toContain(old);

    expect(idsOf(await s.searchFor({ q: '障害', scope: 'bookmarks' }, alice))).toEqual([old]);
    expect(idsOf(await s.searchFor({ q: '障害', scope: 'all' }, alice)).toSorted()).toEqual(
      [old, unsaved, carols].toSorted(),
    );
    expect(idsOf(await s.searchFor({ q: '障害' }, alice))).toHaveLength(3);
    expect(idsOf(await s.searchFor({ q: '障害', scope: 'bookmarks' }, carol))).toEqual([carols]);
    expect(idsOf(await s.searchFor({ q: '障害', scope: 'bookmarks' }, bob))).toEqual([]);
  });

  it('scope=bookmarks でも、非公開にされた他人のノートとゴミ箱のノートは、配る前も後も返さない。管理者のトークンでも自分のブックマークの中で同じ', async () => {
    const s = setup();
    const admin = s.user('admin', { role: 'admin' }).token();
    const bob = s.user('bob').token();
    const nowPrivate = await s.createNote(bob, { title: '共有の手順 A' });
    const nowTrashed = await s.createNote(bob, { title: '共有の手順 B' });
    const kept = await s.createNote(bob, { title: '共有の手順 C' });
    const mine = await s.createNote(admin, { title: '共有の手順 D', visibility: 'private' });
    // ブックマークしていないノートは、読めても返さない
    await s.createNote(bob, { title: '共有の手順 E' });
    await s.deliver();
    for (const id of [nowPrivate, nowTrashed, kept, mine]) await s.bookmark(id, admin);
    expect((await s.putVisibility(nowPrivate, bob, 'private')).status).toBe(200);
    expect((await s.trash(nowTrashed, bob)).status).toBe(204);

    const found = async () =>
      idsOf(await s.searchFor({ q: '手順', scope: 'bookmarks' }, admin)).toSorted();
    expect(await found()).toEqual([kept, mine].toSorted());
    await s.deliver();
    expect(await found()).toEqual([kept, mine].toSorted());
  });

  it('limit 件ずつ返し、nextCursor を cursor に付けると続きを返す。最後のページの nextCursor は null', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const ids: string[] = [];
    for (const minute of [0, 1, 2]) {
      s.setNow(minute);
      ids.push(await s.createNote(token, { title: `手順 ${minute}` }));
    }
    await s.deliver();

    const first = await s.searchFor({ q: '手順', limit: '2' }, token);
    expect(idsOf(first)).toEqual([ids[2], ids[1]]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await s.searchFor(
      { q: '手順', limit: '2', cursor: first.nextCursor ?? '' },
      token,
    );
    expect(idsOf(second)).toEqual([ids[0]]);
    expect(second.nextCursor).toBeNull();
  });

  it('match=all の続きは、nextCursor を同じ q と match に付けて読む', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const ids: string[] = [];
    for (const minute of [0, 1, 2]) {
      s.setNow(minute);
      ids.push(await s.createNote(token, { title: `手順 ${minute}`, markdown: `確認 ${minute}` }));
    }
    s.setNow(3);
    // 連続一致の「手順 確認」には一致するが、題にすべての語はないので後ろに並ぶ
    const literal = await s.createNote(token, { title: '別', markdown: '手順 確認' });
    await s.deliver();

    const query = { q: '確認 手順', match: 'all', limit: '2' };
    const first = await s.searchFor(query, token);
    expect(idsOf(first)).toEqual([literal, ids[2]]);
    const second = await s.searchFor({ ...query, cursor: first.nextCursor ?? '' }, token);
    expect(idsOf(second)).toEqual([ids[1], ids[0]]);
    expect(second.nextCursor).toBeNull();
  });

  /**
   * すべての語がそろう場所の違う 3 件と、題にどの語もある古い記事。基準日時（いま）は 2026-12-17 16:40（日本時間）。
   * 「CSV 先頭ゼロ」をすべての語で探すと、測定CSVは題と節、帳票は複数の節、取込テストは同じ節、早見表は題でそろう
   */
  async function coverageNotes(s: ReturnType<typeof setup>, token: string) {
    s.setAt('2026-06-01T10:00:00+09:00');
    const classic = await s.createNote(token, {
      title: 'CSVの先頭ゼロ早見表',
      markdown: '## 落ちる場面\n\n表計算ソフトで開くと落ちる。',
    });
    s.setAt('2026-10-21T10:00:00+09:00');
    const preparation = await s.createNote(token, {
      title: '取込テストの準備',
      markdown: '## 装置データ\n\nCSV形式の装置データは先頭ゼロを含む識別子で確認します。',
    });
    s.setAt('2026-12-16T10:00:00+09:00');
    const ledger = await s.createNote(token, {
      title: '帳票を開いたら社員番号の桁数が変わった',
      markdown:
        '## 値が変わる例\n\n社員番号の先頭ゼロが消えて桁数が変わる。\n\n## 書き出しの設定\n\nCSVで書き出すときは文字列として保存する。',
    });
    s.setAt('2026-12-17T09:00:00+09:00');
    const importErrors = await s.createNote(token, {
      title: '測定CSVの取込エラーを切り分ける',
      markdown:
        '## E104 の原因と対処\n\n先頭ゼロが落ちた場合、装置IDの「0012」が「12」に変わります。',
    });
    s.setAt('2026-12-17T16:40:00+09:00');
    await s.deliver();
    return { classic, preparation, ledger, importErrors };
  }

  it('古いとしたノートは、あとから公開しても、一致順で同じ合い方のノートの後ろに出る。検索から消えず、更新順では先に出る', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const current = await s.createNote(token, { title: 'ERR_42 復旧手順', markdown: 'A 系統' });
    s.setNow(1);
    const old = await s.createNote(token, { title: 'ERR_42 復旧手順', markdown: 'B 系統' });
    await s.deliver();
    expect(idsOf(await s.searchFor({ q: 'ERR_42' }, token))).toEqual([old, current]);

    const mark = async (status: string) => {
      const res = await s.app.request(`/api/v1/notes/${old}/status`, {
        method: 'PUT',
        headers: { authorization: token, 'content-type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      expect(res.status).toBe(200);
      await s.deliver();
    };
    await mark('outdated');
    for (const match of ['literal', 'all', 'hybrid']) {
      const page = await s.searchFor({ q: 'ERR_42', match }, token);
      expect(page.results.map((r) => [r.id, r.status])).toEqual([
        [current, 'normal'],
        [old, 'outdated'],
      ]);
    }
    const first = await s.searchFor({ q: 'ERR_42', limit: '1' }, token);
    const rest = await s.searchFor(
      { q: 'ERR_42', limit: '1', cursor: first.nextCursor ?? '' },
      token,
    );
    expect([first, rest].map(idsOf)).toEqual([[current], [old]]);
    expect(idsOf(await s.searchFor({ q: 'ERR_42', sort: 'updated' }, token))).toEqual([
      old,
      current,
    ]);

    await mark('normal');
    expect(idsOf(await s.searchFor({ q: 'ERR_42' }, token))).toEqual([old, current]);
  });

  it('結果に語がそろったところ（coverage）を添える。sort=updated は題に含むかによらず公開日時の新しい順、period=7d はいまから 7 日前より後に公開したものだけ', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const n = await coverageNotes(s, token);
    const query = { q: 'CSV 先頭ゼロ', match: 'all' };

    // 一致順（省いたとき）は、どの語も題にあるものが先
    const relevance = await s.searchFor(query, token);
    expect(relevance.results.map((r) => [r.id, r.coverage])).toEqual([
      [n.classic, 'title'],
      [n.importErrors, 'titleAndSection'],
      [n.ledger, 'sections'],
      [n.preparation, 'section'],
    ]);
    expect(await s.searchFor({ ...query, sort: 'relevance' }, token)).toEqual(relevance);
    expect(idsOf(await s.searchFor({ ...query, sort: 'updated' }, token))).toEqual([
      n.importErrors,
      n.ledger,
      n.preparation,
      n.classic,
    ]);
    expect(idsOf(await s.searchFor({ ...query, sort: 'updated', period: '7d' }, token))).toEqual([
      n.importErrors,
      n.ledger,
    ]);
    expect(idsOf(await s.searchFor({ ...query, period: '30d' }, token))).toEqual([
      n.importErrors,
      n.ledger,
    ]);
  });

  it('target=title は、どの語も題にあるノートだけを返し、本文にだけある語では返さない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const n = await coverageNotes(s, token);

    const titleOnly = await s.searchFor(
      { q: 'CSV 先頭ゼロ', match: 'all', target: 'title' },
      token,
    );
    expect(titleOnly.results.map((r) => [r.id, r.coverage])).toEqual([[n.classic, 'title']]);
    // どれも題に含むので、一致順でも公開日時の新しい順
    expect(idsOf(await s.searchFor({ q: 'CSV', target: 'title' }, token))).toEqual([
      n.importErrors,
      n.classic,
    ]);
    expect(idsOf(await s.searchFor({ q: 'CSV', target: 'title', sort: 'updated' }, token))).toEqual(
      [n.importErrors, n.classic],
    );
    expect(idsOf(await s.searchFor({ q: '装置データ', target: 'title' }, token))).toEqual([]);
  });

  /**
   * 濁点・半濁点を分けて書いた文字（NFD。macOS のファイル名や PDF から取り出した文字に多い）は、1 文字で書いた文字（NFC）と見た目が同じ
   */
  describe('濁点を分けて書いた文字', () => {
    const split = (text: string) => text.normalize('NFD');

    it('濁点を分けて書いたノートを、ふつうに打った言葉で探せる。節の見出しと抜粋も、一致したところから作る', async () => {
      const s = setup();
      const token = s.user('alice').token();
      const id = await s.createNote(token, {
        title: split('ダッシュボード'),
        markdown: `${split('# ガイドの前書き\n\nがががが')}\n\n# バックアップ\n\n${split('データを戻す')}`,
      });
      await s.deliver();

      for (const match of ['literal', 'all', 'hybrid']) {
        const page = await s.searchFor({ q: 'データを戻す', match }, token);
        expect(page.results).toEqual([
          expect.objectContaining({
            id,
            matchedIn: 'body',
            heading: { depth: 1, text: 'バックアップ', anchor: 'バックアップ' },
            excerpt: 'ガイドの前書き がががが バックアップ データを戻す',
          }),
        ]);
      }
      const byTitle = await s.searchFor({ q: 'ダッシュボード', target: 'title' }, token);
      expect(byTitle.results).toEqual([expect.objectContaining({ id, coverage: 'title' })]);
    });

    it('濁点を分けて書いたノートを意味の近さだけで見つけたときも、近い節の書き出しと見出しを根拠にする', async () => {
      const s = setup();
      const token = s.user('alice').token();
      const id = await s.createNote(token, {
        title: '献立',
        markdown: split('# 前書き\n\nがががががががが\n\n# 夕食\n\nカレーを作る。'),
      });
      await s.deliver();
      await s.embed();

      const page = await s.searchFor({ q: '料理', match: 'hybrid' }, token);
      expect(page.results).toEqual([
        expect.objectContaining({
          id,
          foundBy: 'semantic',
          heading: { depth: 1, text: '夕食', anchor: '夕食' },
          excerpt: 'カレーを作る。',
        }),
      ]);
    });

    it('濁点を分けた言葉でも、ふつうに書いたノートを探せる。語の数・印・言い換え・続きの位置も、ふつうに打った言葉と同じにする', async () => {
      const s = setup();
      const token = s.user('alice').token();
      await s.setParaphrases([['ガイド', '手引き']]);
      const ids: string[] = [];
      for (const title of ['1 つ目', '2 つ目']) {
        ids.unshift(await s.createNote(token, { title, markdown: 'ガイドを読む' }));
      }
      await s.deliver();

      const page = await s.searchFor({ q: split('ガイド'), limit: '1' }, token);
      expect(idsOf(page)).toEqual(ids.slice(0, 1));
      expect(page.highlights).toEqual(['ガイド']);
      expect(page.paraphrases).toEqual([{ from: 'ガイド', to: '手引き', q: '手引き' }]);
      const cursor = page.nextCursor ?? '';
      expect(idsOf(await s.searchFor({ q: 'ガイド', limit: '1', cursor }, token))).toEqual(
        ids.slice(1),
      );
      const both = await s.searchFor({ q: `ガイド ${split('ガイド')}`, match: 'all' }, token);
      expect(both.highlights).toEqual(['ガイド']);
    });

    it('公開し直して索引が追いつく前でも、濁点を分けて書いた公開中の版を探せる', async () => {
      const s = setup();
      const token = s.user('alice').token();
      const id = await s.createNote(token, { title: '手順', markdown: 'データを戻す' });
      await s.deliver();
      expect(
        (await s.patch(`/notes/${id}`, token, '0', { markdown: split('データを戻す手順') })).status,
      ).toBe(200);
      expect((await s.publish(id, token, '1')).status).toBe(200);

      const page = await s.searchFor({ q: 'データを戻す' }, token);
      expect(page.results).toEqual([
        expect.objectContaining({ id, revision: 2, excerpt: 'データを戻す手順' }),
      ]);
    });

    it('濁点を分けた文字が入った添付ファイルも、ふつうに打った言葉で探せる', async () => {
      const s = setup();
      const token = s.user('alice').token();
      const file = await s.uploadPdf(token, 'guide.pdf', split('バージョンアップの手順'));
      const id = await s.createNote(token, { title: '資料', markdown: file.link });
      await s.deliver();

      const page = await s.searchFor({ q: 'バージョン', target: 'withAttachments' }, token);
      expect(page.results).toEqual([
        expect.objectContaining({
          id,
          matchedIn: 'attachment',
          attachments: [expect.objectContaining({ excerpt: 'バージョンアップの手順' })],
        }),
      ]);
    });
  });

  describe('添付ファイルの文字（target=withAttachments）', () => {
    it('添付を探した本人の画面だけに、過去 24 時間の読み取り状況を添える', async () => {
      const s = setup();
      const alice = s.user('alice');
      const token = alice.token();
      await s.uploadPdf(token, '資料.pdf');
      await s.uploadPdf(token, '表.pdf', null);
      await s.uploadPdf(token, '予定.pdf', '日程');
      const search = async (cookie: string, target = 'withAttachments') => {
        const res = await s.app.request(`/api/v1/search?q=missing&target=${target}`, {
          headers: { cookie },
        });
        expect(res.status).toBe(200);
        return res.json();
      };
      const cookie = await alice.cookie();
      expect(await search(cookie)).toMatchObject({
        results: [],
        recentUploads: { pending: 1, unreadable: 1, read: 1 },
      });
      expect(await search(await s.user('bob').cookie())).toMatchObject({
        recentUploads: { pending: 0, unreadable: 0, read: 0 },
      });
      expect(await search(cookie, 'any')).not.toHaveProperty('recentUploads');
      expect(
        await s.searchFor({ q: 'missing', target: 'withAttachments' }, token),
      ).not.toHaveProperty('recentUploads');
      vi.spyOn(s.attachments, 'contentCounts').mockRejectedValueOnce(new Error('集計失敗'));
      expect(await search(cookie)).not.toHaveProperty('recentUploads');
      s.setNow(24 * 60 + 1);
      expect(await search(cookie)).toMatchObject({
        recentUploads: { pending: 0, unreadable: 0, read: 0 },
      });
    });

    it('本文にない語を添付ファイルの文字で探し、ファイルごとの ID・ファイル名・URL・抜粋を根拠に返す。any と title では添付ファイルの文字で探さない', async () => {
      const s = setup();
      const token = s.user('alice').token();
      const table = await s.uploadPdf(
        token,
        '測定表.pdf',
        '測定表\n\nE-1234 温度が上限を超えた\n\n対処は再起動',
      );
      const id = await s.createNote(token, {
        title: '測定手順書',
        markdown: `# 手順\n\n測定の前に装置を温める\n\n${table.link}`,
      });
      await s.deliver();

      const page = await s.searchFor({ q: 'E-1234', target: 'withAttachments' }, token);
      expect(page.attachmentSearch).toBe('searched');
      expect(page.results).toEqual([
        expect.objectContaining({
          id,
          url: `/notes/${id}`,
          revision: 1,
          excerpt: '測定表 E-1234 温度が上限を超えた 対処は再起動',
          attachments: [
            {
              id: table.id,
              filename: '測定表.pdf',
              url: table.url,
              excerpt: '測定表 E-1234 温度が上限を超えた 対処は再起動',
            },
          ],
          matchedIn: 'attachment',
          coverage: 'attachment',
        }),
      ]);
      // ページ番号は返さない
      expect(Object.keys(page.results[0] ?? {})).not.toContain('page');
      // 語ごとに題・本文・PDF のどれかにあればよい
      expect(
        idsOf(
          await s.searchFor({ q: '測定手順 上限', match: 'all', target: 'withAttachments' }, token),
        ),
      ).toEqual([id]);
      // 題か本文にある語は、PDF にもあっても本文の根拠を返す
      expect(
        (await s.searchFor({ q: '測定', target: 'withAttachments' }, token)).results.map(
          (r) => r.matchedIn,
        ),
      ).toEqual(['body']);
      for (const target of ['any', 'title']) {
        expect(await s.searchFor({ q: 'E-1234', target }, token)).toEqual({
          results: [],
          nextCursor: null,
          paraphrases: [],
          highlights: ['E-1234'],
          hasIdentifierTerms: true,
        });
      }
    });

    it('まだ読んでいない・読めない・文字のない（画像だけの）PDF は探さず、読み終えて配ったあとに探せる', async () => {
      const s = setup();
      const token = s.user('alice').token();
      const pending = await s.uploadPdf(token, '読み取り中.pdf');
      const broken = await s.uploadPdf(token, '壊れた.pdf', null);
      const scanned = await s.uploadPdf(token, 'スキャン.pdf', '');
      const id = await s.createNote(token, {
        title: '点検の記録',
        markdown: [pending.link, broken.link, scanned.link].join('\n\n'),
      });
      await s.deliver();
      const found = async () =>
        idsOf(await s.searchFor({ q: 'A-100', target: 'withAttachments' }, token));
      expect(await found()).toEqual([]);

      const detail = async (fileId: string) =>
        (await (await s.request(`/attachments/${fileId}`, token)).json()) as {
          content: { status: string; hasText?: boolean };
        };
      expect((await detail(scanned.id)).content).toMatchObject({ status: 'read', hasText: false });
      expect((await detail(broken.id)).content).toEqual({ status: 'unreadable' });
      expect((await detail(pending.id)).content).toEqual({ status: 'pending' });

      // ノートを公開し直さなくても、PDF を読み終えて配れば探せる
      await s.attachments.saveContent(
        pending.id,
        {
          status: 'read',
          text: '型番 A-100 の点検表',
          pdf: {
            pageCount: 1,
            cover: { storageKey: 'k', contentType: 'image/webp', width: 480, height: 679 },
          },
        },
        now,
      );
      expect(await found()).toEqual([]);
      await s.deliver();
      expect(await found()).toEqual([id]);
      expect((await detail(pending.id)).content).toMatchObject({ status: 'read', hasText: true });
    });

    it('下書きにだけ書いた PDF と、ほかの人の PDF を書いたノート（再利用）は、PDF の文字では返さない', async () => {
      const s = setup();
      const alice = s.user('alice').token();
      const bob = s.user('bob').token();
      const table = await s.uploadPdf(alice, '測定表.pdf', 'E-1234 温度が上限を超えた');
      const original = await s.createNote(alice, { title: '元の手順', markdown: table.link });
      // bob がアリスの PDF を自分のノートに書く（再利用）
      await s.createNote(bob, { title: '借りた手順', markdown: table.link });
      // 公開したあと、下書きにだけ PDF を書く
      const later = await s.uploadPdf(alice, '追記.pdf', 'Z-9 下書きだけの型番');
      const draft = await s.createNote(alice, { title: '追記の手順', markdown: '本文' });
      expect((await s.patch(`/notes/${draft}`, alice, '0', { markdown: later.link })).status).toBe(
        200,
      );
      await s.deliver();

      for (const token of [alice, bob]) {
        expect(idsOf(await s.searchFor({ q: 'E-1234', target: 'withAttachments' }, token))).toEqual(
          [original],
        );
        expect(idsOf(await s.searchFor({ q: 'Z-9', target: 'withAttachments' }, token))).toEqual(
          [],
        );
      }
    });

    it('PDF を差し替えて公開し直すと、配る前から外した PDF の文字では返さず、配ったあとは新しい PDF で返す', async () => {
      const s = setup();
      const token = s.user('alice').token();
      const old = await s.uploadPdf(token, '旧版.pdf', '旧型番 A-100');
      const replaced = await s.uploadPdf(token, '新版.pdf', '新型番 B-200');
      const id = await s.createNote(token, { title: '装置の手順', markdown: old.link });
      await s.deliver();
      const found = async (q: string) =>
        idsOf(await s.searchFor({ q, target: 'withAttachments' }, token));
      expect(await found('A-100')).toEqual([id]);

      expect((await s.patch(`/notes/${id}`, token, '0', { markdown: replaced.link })).status).toBe(
        200,
      );
      expect((await s.publish(id, token, '1')).status).toBe(200);
      expect(await found('A-100')).toEqual([]);
      expect(await found('B-200')).toEqual([]);
      await s.deliver();
      expect(await found('A-100')).toEqual([]);
      expect(await found('B-200')).toEqual([id]);
    });

    it('PDF の文字で一致したノートも、非公開・ゴミ箱・復帰では、ノートのいまの状態で絞る', async () => {
      const s = setup();
      const alice = s.user('alice').token();
      const bob = s.user('bob').token();
      const table = await s.uploadPdf(alice, '測定表.pdf', 'E-1234 温度が上限を超えた');
      const id = await s.createNote(alice, { title: '測定手順書', markdown: table.link });
      await s.deliver();
      const found = async (token: string) =>
        idsOf(await s.searchFor({ q: 'E-1234', target: 'withAttachments' }, token));
      expect(await found(bob)).toEqual([id]);

      expect((await s.putVisibility(id, alice, 'private')).status).toBe(200);
      expect(await found(bob)).toEqual([]);
      await s.deliver();
      expect(await found(bob)).toEqual([]);
      expect(await found(alice)).toEqual([id]);
      expect((await s.putVisibility(id, alice, 'public')).status).toBe(200);
      await s.deliver();
      expect(await found(bob)).toEqual([id]);

      expect((await s.trash(id, alice)).status).toBe(204);
      expect(await found(alice)).toEqual([]);
      await s.deliver();
      expect(await found(alice)).toEqual([]);
      expect((await s.request(`/notes/${id}/restore`, alice, { trashGeneration: 1 })).status).toBe(
        200,
      );
      await s.deliver();
      expect(await found(bob)).toEqual([id]);
    });

    it('PDF を含めて探せなかったら、題と本文だけで探した結果を返し、attachmentSearch を failed にする', async () => {
      const s = setup();
      const token = s.user('alice').token();
      const table = await s.uploadPdf(token, '測定表.pdf', 'E-1234 の表');
      const inBody = await s.createNote(token, { title: 'エラー一覧', markdown: 'E-1234 は温度' });
      await s.createNote(token, { title: '測定手順書', markdown: table.link });
      await s.deliver();
      const search = s.search.search.bind(s.search);
      s.search.search = async (query) => {
        if (query.target === 'withAttachments') throw new Error('PDF の索引を読めない');
        return search(query);
      };

      const page = await s.searchFor({ q: 'E-1234', target: 'withAttachments' }, token);
      expect(page.attachmentSearch).toBe('failed');
      expect(page.results.map((r) => [r.id, r.matchedIn])).toEqual([[inBody, 'body']]);
    });
  });

  it('period は、いまからちょうどその日数前に公開したものを含み、それより前のものを含まない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    s.setAt('2026-11-17T16:39:59+09:00');
    await s.createNote(token, { title: '手順 30 日と 1 秒前' });
    s.setAt('2026-11-17T16:40:00+09:00');
    const thirty = await s.createNote(token, { title: '手順 30 日前' });
    s.setAt('2026-12-10T16:40:00+09:00');
    const seven = await s.createNote(token, { title: '手順 7 日前' });
    s.setAt('2026-12-17T16:40:00+09:00');
    await s.deliver();

    expect(idsOf(await s.searchFor({ q: '手順', period: '30d' }, token))).toEqual([seven, thirty]);
    expect(idsOf(await s.searchFor({ q: '手順', period: '7d' }, token))).toEqual([seven]);
  });

  it('sort=updated の続きは、同じ公開日時のノートを ID の大きい順に並べ、nextCursor で漏れも重なりもなく読める', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const same: string[] = [];
    for (const title of ['手順 A', '手順 B', '手順 C']) {
      same.push(await s.createNote(token, { title: '別', markdown: title }));
    }
    s.setNow(-1);
    const older = await s.createNote(token, { title: '手順 D' });
    await s.deliver();

    const expected = [...same.toSorted((a, b) => (a < b ? 1 : -1)), older];
    expect(idsOf(await s.searchFor({ q: '手順', sort: 'updated' }, token))).toEqual(expected);
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await s.searchFor(
        { q: '手順', sort: 'updated', limit: '1', ...(cursor === null ? {} : { cursor }) },
        token,
      );
      ids.push(...idsOf(page));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(ids).toEqual(expected);
  });

  it('period で絞った続きは、最初のページを読んだ時刻から決めた期間で読む（読み進めるあいだに時刻が進んでも期間の起点を動かさない）', async () => {
    const s = setup();
    const token = s.user('alice').token();
    s.setAt('2026-12-10T17:00:00+09:00');
    const older = await s.createNote(token, { title: '手順 前' });
    s.setAt('2026-12-17T15:40:00+09:00');
    const newer = await s.createNote(token, { title: '手順 後' });
    s.setAt('2026-12-17T16:40:00+09:00');
    await s.deliver();

    const query = { q: '手順', period: '7d', limit: '1' };
    const first = await s.searchFor(query, token);
    expect(idsOf(first)).toEqual([newer]);
    // 1 時間進むと、older は 7 日より前になる
    s.setAt('2026-12-17T17:40:00+09:00');
    const second = await s.searchFor({ ...query, cursor: first.nextCursor ?? '' }, token);
    expect(idsOf(second)).toEqual([older]);
    expect(idsOf(await s.searchFor({ q: '手順', period: '7d' }, token))).toEqual([newer]);
  });

  it('cursor を作ったときと探す語・author・tag・sort・target・period・scope・aiGenerated のどれかが違えば 400。同じなら続きを返す', async () => {
    const s = setup();
    const bob = s.user('bob');
    const token = s.user('alice').token();
    for (const minute of [0, 1]) {
      s.setNow(minute);
      await s.createNote(bob.token(), { title: `待機 手順 ${minute}`, tags: ['運用'] });
    }
    s.setAt('2026-11-26T10:02:00+09:00');
    await s.deliver();

    const query = { q: '待機 手順', match: 'all', author: 'bob', tag: '運用', limit: '1' };
    const { nextCursor } = await s.searchFor(query, token);
    const cursor = nextCursor ?? '';
    expect(idsOf(await s.searchFor({ ...query, cursor }, token))).toHaveLength(1);
    const changes: Record<string, string>[] = [
      { q: '待機' },
      { match: 'literal' },
      { author: 'alice' },
      { tag: '設計' },
      { sort: 'updated' },
      { target: 'title' },
      { period: '7d' },
      { scope: 'bookmarks' },
      { aiGenerated: 'hide' },
    ];
    for (const changed of changes) {
      await expectProblem(
        await s.request(`/search?${new URLSearchParams({ ...query, ...changed, cursor })}`, token),
        400,
        'BAD_REQUEST',
      );
    }
  });

  it('sort・target・period・scope・aiGenerated が決まった値でなければ 400', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const params: Record<string, string>[] = [
      { sort: 'popular' },
      { target: 'body' },
      { period: '1d' },
      { scope: 'mine' },
      { aiGenerated: 'only' },
    ];
    for (const param of params) {
      await expectProblem(
        await s.request(`/search?${new URLSearchParams({ q: '手順', ...param })}`, token),
        400,
        'BAD_REQUEST',
      );
    }
  });

  it('形の正しくない cursor は 400', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    for (const cursor of [
      'not-a-cursor',
      encode({ updatedAt: '2026-11-26T01:00:00.000Z', id: crypto.randomUUID() }),
      // 古いかの印のない位置
      encode({ titleMatch: true, updatedAt: '2026-11-26T01:00:00.000Z', id: crypto.randomUUID() }),
      encode({ titleMatch: 'yes', updatedAt: '2026-11-26T01:00:00.000Z', id: crypto.randomUUID() }),
    ]) {
      await expectProblem(
        await s.request(`/search?${new URLSearchParams({ q: '手順', cursor })}`, token),
        400,
        'BAD_REQUEST',
      );
    }
  });

  it('q がないか、空白だけか、201 文字以上なら 400。limit が 1 から 100 の整数でなければ 400', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const queries: Record<string, string>[] = [
      {},
      { q: '' },
      { q: '   ' },
      { q: 'あ'.repeat(201) },
      { q: '手順', limit: '0' },
      { q: '手順', limit: '101' },
      { q: '手順', match: 'any' },
      { q: 'a b c d e f g h i', match: 'all' },
    ];
    for (const query of queries) {
      await expectProblem(
        await s.request(`/search?${new URLSearchParams(query)}`, token),
        400,
        'BAD_REQUEST',
      );
    }
    expect((await s.request(`/search?q=${'あ'.repeat(200)}`, token)).status).toBe(200);
    // all で探せるのは 8 語まで。英字の大文字と小文字だけが違う語は 1 つと数え、literal は語の数を問わない
    const allowed: Record<string, string>[] = [
      { q: 'a b c d e f g h', match: 'all' },
      { q: 'a b c d e f g h H', match: 'all' },
      { q: 'a b c d e f g h i' },
      { q: 'a b c d e f g h i', match: 'literal' },
    ];
    for (const query of allowed) {
      expect((await s.request(`/search?${new URLSearchParams(query)}`, token)).status).toBe(200);
    }
  });

  it('トークンがなければ 401、スコープのないトークンは 403。読み取りだけのトークンで探せる', async () => {
    const s = setup();
    const alice = s.user('alice');
    const res = await s.request('/search?q=a');
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(res, 401, 'UNAUTHORIZED');
    await expectProblem(await s.request('/search?q=a', alice.token([])), 403, 'FORBIDDEN');
    expect((await s.request('/search?q=a', alice.token(['notes:read']))).status).toBe(200);
  });
});

describe('GET /search の言い換えの提案', () => {
  it('辞書の組の言い方が q にあれば、ほかの言い方に替えた言葉を paraphrases に添える。結果は元の q のままで、提案の q で探すと言い換えた言い方のノートを返す', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const zeroDrop = await s.createNote(token, {
      title: 'CSV の取り込み',
      markdown: '先頭ゼロが落ちる場合は文字列として読む',
    });
    await s.createNote(token, { title: '別の話', markdown: '関係のない本文' });
    await s.deliver();
    await s.setParaphrases([
      ['ログイン', 'サインイン'],
      ['先頭の0が消える', '先頭ゼロが落ちる'],
    ]);

    const original = await s.searchFor({ q: '先頭の0が消える' }, token);
    expect(original).toEqual({
      results: [],
      nextCursor: null,
      paraphrases: [{ from: '先頭の0が消える', to: '先頭ゼロが落ちる', q: '先頭ゼロが落ちる' }],
      highlights: ['先頭の0が消える'],
      hasIdentifierTerms: false,
    });
    const related = await s.searchFor({ q: original.paraphrases[0]?.q ?? '' }, token);
    expect(idsOf(related)).toEqual([zeroDrop]);
    expect(related.paraphrases).toEqual([
      { from: '先頭ゼロが落ちる', to: '先頭の0が消える', q: '先頭の0が消える' },
    ]);
    expect((await s.searchFor({ q: 'CSV' }, token)).paraphrases).toEqual([]);
  });

  it('q の識別子を言い換えた言葉にそのまま残す提案だけを返すので、提案の q で探しても違う番号の手順は出ない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const err42 = await s.createNote(token, { title: 'ERR_42 の障害対応', markdown: '再起動する' });
    await s.createNote(token, { title: 'ERR_43 の障害対応', markdown: '再起動する' });
    await s.deliver();
    await s.setParaphrases([
      ['ERR_42', 'ERR_43'],
      ['エラー', '障害'],
    ]);

    const { results, paraphrases } = await s.searchFor({ q: 'ERR_42 エラー', match: 'all' }, token);
    expect(results).toEqual([]);
    expect(paraphrases).toEqual([{ from: 'エラー', to: '障害', q: 'ERR_42 障害' }]);
    expect(idsOf(await s.searchFor({ q: 'ERR_42 障害', match: 'all' }, token))).toEqual([err42]);
  });

  it('ブックマーク内（scope=bookmarks）・添付ファイルも含めて（target=withAttachments）探しても提案を添え、提案の q を同じ条件で送ると、ブックマークしたノートの PDF の言い換えた言い方で返す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const sheet = await s.uploadPdf(
      bob,
      '取込手順.pdf',
      'CSV の取り込み\n\n先頭ゼロが落ちる場合は文字列として読む',
    );
    const saved = await s.createNote(bob, { title: 'CSV の手順', markdown: sheet.link });
    const other = await s.uploadPdf(bob, '別の手順.pdf', '先頭ゼロが落ちるときの別の対処');
    await s.createNote(bob, { title: 'もう一つの手順', markdown: other.link });
    await s.bookmark(saved, alice);
    await s.deliver();
    await s.setParaphrases([['先頭の0が消える', '先頭ゼロが落ちる']]);

    const conditions = { target: 'withAttachments', scope: 'bookmarks' };
    const original = await s.searchFor({ q: '先頭の0が消える', ...conditions }, alice);
    expect(original).toEqual({
      results: [],
      nextCursor: null,
      attachmentSearch: 'searched',
      paraphrases: [{ from: '先頭の0が消える', to: '先頭ゼロが落ちる', q: '先頭ゼロが落ちる' }],
      highlights: ['先頭の0が消える'],
      hasIdentifierTerms: false,
    });
    const related = await s.searchFor({ q: '先頭ゼロが落ちる', ...conditions }, alice);
    expect(related.results).toEqual([
      expect.objectContaining({ id: saved, matchedIn: 'attachment', coverage: 'attachment' }),
    ]);
    // ブックマークの外で同じ言い方の PDF を持つノートは、範囲を広げたときだけ返す
    expect(
      idsOf(await s.searchFor({ q: '先頭ゼロが落ちる', target: 'withAttachments' }, alice)),
    ).toHaveLength(2);
  });

  it('同じ条件の q として送れない提案（すべての語で語の数が上限を超える・長さが上限を超える）は返さず、5 個までにする', async () => {
    const s = setup();
    const token = s.user('alice').token();
    await s.setParaphrases([['ログイン', 'サイン イン', 'サインインする', 'ログオン']]);

    const words = 'a b c d e f g ログイン';
    expect(
      (await s.searchFor({ q: words, match: 'all' }, token)).paraphrases.map((p) => p.q),
    ).toEqual(['a b c d e f g サインインする', 'a b c d e f g ログオン']);
    expect((await s.searchFor({ q: words }, token)).paraphrases.map((p) => p.q)).toEqual([
      'a b c d e f g サイン イン',
      'a b c d e f g サインインする',
      'a b c d e f g ログオン',
    ]);
    const long = `${'あ'.repeat(196)}ログイン`;
    expect((await s.searchFor({ q: long }, token)).paraphrases.map((p) => p.q)).toEqual([
      `${'あ'.repeat(196)}ログオン`,
    ]);

    await s.setParaphrases([
      ['ログイン', 'サインイン', 'ログオン', 'サインオン', '認証', '入室', '入館'],
    ]);
    expect((await s.searchFor({ q: 'ログイン' }, token)).paraphrases.map((p) => p.q)).toEqual([
      'サインイン',
      'ログオン',
      'サインオン',
      '認証',
      '入室',
    ]);
  });
});

describe('GET /search の match=hybrid（おすすめ）', () => {
  /** 意味検索の話題（二重・重複・再実行）の語が多いノートと、語の一致だけのノート */
  const notesOf = async (s: ReturnType<typeof setup>, token: string) => {
    s.setNow(0);
    const both = await s.createNote(token, {
      title: 'バッチの再実行',
      markdown:
        '## 手順\n\n二重に送らないよう、送った印を確かめてから再実行する。料理の手順と同じく順に。',
    });
    s.setNow(1);
    const semanticOnly = await s.createNote(token, {
      title: 'ジョブのやり直し',
      markdown:
        '書き出し\n\n## 重複の防ぎ方\n\n重複して処理しないよう、印を確かめてから再実行する。',
    });
    s.setNow(2);
    const fulltextOnly = await s.createNote(token, {
      title: 'カレーの作り方',
      markdown:
        '## 煮込み\n\nカレーを鍋で煮込む。料理の途中で二重に味見する。カレー カレー 料理 鍋',
    });
    s.setNow(3);
    const unrelated = await s.createNote(token, {
      title: '会議室の予約',
      markdown: '会議室を予約する。',
    });
    await s.deliver();
    await s.embed();
    return { both, semanticOnly, fulltextOnly, unrelated };
  };

  it('全文だけ・意味だけ・両方で見つけたノートを RRF の順で 1 つの results に並べ、foundBy と semanticSearch: searched を添える。意味だけの結果は、意味が近い節の書き出しと見出しを根拠にする', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const { both, semanticOnly, fulltextOnly } = await notesOf(s, token);

    const page = await s.searchFor({ q: '二重', match: 'hybrid' }, token);
    // 全文検索は公開の新しい順に [fulltextOnly, both]、意味検索は近い順に [semanticOnly, both]。both は両方の 2 位で 1 位、
    // 片方の 1 位どうしの fulltextOnly と semanticOnly は同じ得点なので、全文の順位がある fulltextOnly が先
    expect(page.results.map((r) => [r.id, r.foundBy])).toEqual([
      [both, 'both'],
      [fulltextOnly, 'fulltext'],
      [semanticOnly, 'semantic'],
    ]);
    expect(page.semanticSearch).toBe('searched');
    expect(page.nextCursor).toBeNull();
    // 両方で見つけたノートは、文字の一致から根拠を作る
    expect(page.results[0]).toMatchObject({
      matchedIn: 'body',
      coverage: 'section',
      heading: { depth: 2, text: '手順', anchor: '手順' },
    });
    // 意味だけで見つけたノートは、意味が近い節の書き出しと見出し。語の一致したところは作らない
    expect(page.results[2]).toMatchObject({
      matchedIn: 'semantic',
      coverage: 'semantic',
      excerpt: '重複して処理しないよう、印を確かめてから再実行する。',
      heading: { depth: 2, text: '重複の防ぎ方', anchor: '重複の防ぎ方' },
      revision: 1,
      url: `/notes/${semanticOnly}`,
    });
    expect(page.results[2]).not.toHaveProperty('excerpts');
  });

  it('target が withAttachments なら、言い方の違う添付ファイルの中身も意味の近さで見つけ、そのファイルと節の書き出しを根拠にする。読めない人には出さない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const file = await s.uploadPdf(
      alice,
      '運用手順.pdf',
      '# 連絡先\n\n情シス\n\n# 再実行\n\n重複して処理しないよう、印を確かめる。',
    );
    const id = await s.createNote(alice, { title: '資料の置き場', markdown: file.link });
    await s.deliver();
    await s.embed();
    const query = { q: '二重', match: 'hybrid', target: 'withAttachments' };

    const page = await s.searchFor(query, bob);
    expect(page).toMatchObject({ semanticSearch: 'searched', attachmentSearch: 'searched' });
    const excerpt = '再実行 重複して処理しないよう、印を確かめる。';
    expect(page.results).toEqual([
      expect.objectContaining({
        id,
        foundBy: 'semantic',
        matchedIn: 'semantic',
        coverage: 'semantic',
        excerpt,
        attachments: [{ id: file.id, filename: '運用手順.pdf', url: file.url, excerpt }],
      }),
    ]);
    expect(page.results[0]).not.toHaveProperty('heading');
    // target を省けば、添付ファイルは探さない
    const bodyOnly = await s.searchFor({ q: '二重', match: 'hybrid' }, bob);
    expect(bodyOnly.results).toEqual([]);
    expect(bodyOnly).not.toHaveProperty('attachmentSearch');
    // 公開し直しても、ファイルの節は作り直さずに使う
    const embeds = s.embedded.length;
    expect((await s.patch(`/notes/${id}`, alice, '0', { title: '資料' })).status).toBe(200);
    expect((await s.publish(id, alice, '1')).status).toBe(200);
    await s.deliver();
    await s.embed();
    expect(s.embedded.slice(embeds).flat().join()).not.toContain('印を確かめる');
    expect(idsOf(await s.searchFor(query, bob))).toEqual([id]);
    expect((await s.putVisibility(id, alice, 'private')).status).toBe(200);
    await s.deliver();
    expect(idsOf(await s.searchFor(query, bob))).toEqual([]);
    expect(idsOf(await s.searchFor(query, alice))).toEqual([id]);
  });

  it('match を省く・all・literal は、いままでどおり語の一致だけで返し、foundBy と semanticSearch を含めず、埋め込みを呼ばない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const { both, fulltextOnly } = await notesOf(s, token);

    for (const match of [undefined, 'all', 'literal']) {
      const page = await s.searchFor({ q: '二重', ...(match && { match }) }, token);
      expect(idsOf(page)).toEqual([fulltextOnly, both]);
      expect(page).not.toHaveProperty('semanticSearch');
      for (const result of page.results) expect(result).not.toHaveProperty('foundBy');
    }
    expect(s.queryEmbeds()).toBe(0);
  });

  it('q が識別子だけ（ERR_42）なら、埋め込みを呼ばず（semanticSearch: skipped）、識別子全体で照合して ERR_420・ERR_42A・ERRX42・XERR_42 を返さない。partial と literal は語の途中にも一致する', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const ids = new Map<string, string>();
    for (const [minute, code] of ['ERR_42', 'ERR_420', 'ERR_42A', 'ERRX42', 'XERR_42'].entries()) {
      s.setNow(minute);
      ids.set(code, await s.createNote(token, { title: `${code} の対処`, markdown: '再実行する' }));
    }
    await s.deliver();
    await s.embed();

    const page = await s.searchFor({ q: 'ERR_42', match: 'hybrid' }, token);
    expect(page.results.map((r) => [r.id, r.foundBy])).toEqual([[ids.get('ERR_42'), 'fulltext']]);
    expect(page.semanticSearch).toBe('skipped');
    expect(s.queryEmbeds()).toBe(0);
    for (const match of ['partial', 'literal']) {
      expect(idsOf(await s.searchFor({ q: 'ERR_42', match }, token))).toEqual(
        ['XERR_42', 'ERR_42A', 'ERR_420', 'ERR_42'].map((code) => ids.get(code)),
      );
    }
  });

  it('識別子の一致は、おすすめと、更新順やタイトルのみで使うすべての語（all）とで変わらない。ほかの語と一緒でも同じで、partial だけが違う番号にも一致する', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const create = (minute: number, title: string, markdown: string) => {
      s.setNow(minute);
      return s.createNote(token, { title, markdown });
    };
    const current = await create(0, 'ERR_42 復旧手順｜現行', 'v1.2、センサー');
    const old = await create(1, 'ERR_42 復旧手順｜旧版', 'v1.1');
    const other = await create(2, 'ERR_420 復旧手順｜別機種', 'v1.20');
    await s.deliver();

    for (const q of ['ERR_42', 'err_42', 'ERR_42 復旧']) {
      const same: Record<string, string>[] = [
        { match: 'hybrid' },
        { match: 'all' },
        { match: 'all', sort: 'updated' },
        { match: 'all', target: 'title' },
        { match: 'all', target: 'withAttachments', sort: 'updated' },
      ];
      for (const conditions of same) {
        expect(idsOf(await s.searchFor({ q, ...conditions }, token))).toEqual([old, current]);
      }
      expect(idsOf(await s.searchFor({ q, match: 'partial' }, token))).toEqual([
        other,
        old,
        current,
      ]);
    }
    expect(idsOf(await s.searchFor({ q: 'v1.2 復旧', match: 'all' }, token))).toEqual([current]);
    expect(idsOf(await s.searchFor({ q: 'ERR_4 復旧', match: 'all' }, token))).toEqual([]);
    expect(idsOf(await s.searchFor({ q: 'ERR_4 復旧', match: 'partial' }, token))).toEqual([
      other,
      old,
      current,
    ]);
  });

  it('all と partial は結果が違うので、片方の cursor をもう片方の続きに使えない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    for (const code of ['ERR_42', 'ERR_42']) {
      await s.createNote(token, { title: `${code} の対処`, markdown: '再実行する' });
    }
    await s.deliver();
    const cursorOf = async (match: string) =>
      (await s.searchFor({ q: 'ERR_42', match, limit: '1' }, token)).nextCursor ?? '';
    const cursors = { all: await cursorOf('all'), partial: await cursorOf('partial') };
    const read = async (match: string, cursor: string) =>
      (await s.request(`/search?${new URLSearchParams({ q: 'ERR_42', match, cursor })}`, token))
        .status;
    expect(await read('all', cursors.all)).toBe(200);
    expect(await read('partial', cursors.partial)).toBe(200);
    expect(await read('all', cursors.partial)).toBe(400);
    expect(await read('partial', cursors.all)).toBe(400);
  });

  it('highlights は、題と抜粋で語に一致したところを、照合と同じ決まりで探す正規表現。おすすめとすべての語では識別子全体で照合する', async () => {
    const s = setup();
    const token = s.user('alice').token();
    await s.createNote(token, { title: 'v1.20 と v1.2 の手順', markdown: '再実行する' });
    await s.deliver();
    await s.embed();
    const marked = (patterns: string[], text: string) =>
      patterns.flatMap((p) => [...text.matchAll(new RegExp(p, 'giu'))].map((m) => [m.index, m[0]]));

    for (const match of ['hybrid', 'all']) {
      const whole = await s.searchFor({ q: 'v1.2 手順', match }, token);
      expect(marked(whole.highlights, 'v1.20 と v1.2 の手順')).toEqual([
        [8, 'v1.2'],
        [14, '手順'],
      ]);
    }
    const partial = await s.searchFor({ q: 'v1.2 手順', match: 'partial' }, token);
    expect(marked(partial.highlights, 'v1.20 と v1.2 の手順')).toEqual([
      [0, 'v1.2'],
      [8, 'v1.2'],
      [14, '手順'],
    ]);
    const literal = await s.searchFor({ q: 'v1.2  の', match: 'literal' }, token);
    expect(marked(literal.highlights, 'v1.20 と v1.2 の手順')).toEqual([[8, 'v1.2 の']]);
  });

  it('hasIdentifierTerms は、頭か終わりが識別子の語があるか（一致のしかたによって結果が変わりうるか）。連続一致でも、空白で区切った語で決める', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const has = async (q: string, match = 'partial') =>
      (await s.searchFor({ q, match }, token)).hasIdentifierTerms;
    expect(await has('ERR_42')).toBe(true);
    expect(await has('復旧 ERR_42')).toBe(true);
    expect(await has('ERR_42の復旧')).toBe(true);
    expect(await has('復旧 ERR_42 手順', 'literal')).toBe(true);
    expect(await has('復旧 手順')).toBe(false);
    expect(await has('CSV 0')).toBe(false);
  });

  it('ERR_42 二重に処理したくない は、ERR_42 を含む節だけから意味で探し、同じノートのほかの節（ERR_43）の手順も ERR_420 の手順も根拠にしない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const procedure = '重複して処理しないよう、印を確かめてから再実行する。';
    const right = await s.createNote(token, {
      title: 'ジョブの手順',
      markdown: `## ERR_42 が出たら\n\n${procedure}`,
    });
    const otherSection = await s.createNote(token, {
      title: 'エラーの一覧',
      markdown: `## ERR_42 が出たら\n\n設定を見直す。\n\n## ERR_43 が出たら\n\n${procedure}`,
    });
    const otherCode = await s.createNote(token, {
      title: '古いジョブ',
      markdown: `## ERR_420 が出たら\n\n${procedure}`,
    });
    await s.deliver();
    await s.embed();

    const page = await s.searchFor({ q: 'ERR_42 二重に処理したくない', match: 'hybrid' }, token);
    expect(page.results).toMatchObject([
      {
        id: right,
        foundBy: 'semantic',
        matchedIn: 'semantic',
        excerpt: procedure,
        heading: { text: 'ERR_42 が出たら' },
      },
    ]);
    expect(idsOf(page)).not.toContain(otherSection);
    expect(idsOf(page)).not.toContain(otherCode);
    expect(page.semanticSearch).toBe('searched');
  });

  it('該当する記事のない質問では、意味が遠い節で一覧を埋めず 0 件を返す。先頭の0が消える の単独の 0 は識別子にしないので、意味でも探す', async () => {
    const s = setup();
    const token = s.user('alice').token();
    await notesOf(s, token);
    const nothing = await s.searchFor({ q: '給与の振り込み日', match: 'hybrid' }, token);
    expect(nothing).toMatchObject({ results: [], nextCursor: null, semanticSearch: 'searched' });

    const before = s.queryEmbeds();
    await s.searchFor({ q: '先頭の0が消える', match: 'hybrid' }, token);
    expect(s.queryEmbeds()).toBe(before + 1);
  });

  it.each([
    {
      q: '山田花子はいつ生まれた？',
      answer: '山田花子は1950年4月2日に生まれた。',
      others: ['山田花子は京都で生まれた。', '山田花子の作品の一覧。'],
    },
    {
      q: '山田花子はどこで生まれた？',
      answer: '山田花子は京都で生まれた。',
      others: [],
    },
    {
      q: 'アップロードできる容量の上限は？',
      answer: 'アップロードできる容量は 20MB まで。',
      others: ['アップロードできる容量の下限は 1KB。'],
    },
    {
      q: 'アップロードできる容量の下限は？',
      answer: 'アップロードできる容量は 1KB 以上。',
      others: ['アップロードできる容量の上限は 20MB。'],
    },
    {
      q: 'サンプルDBのバージョンは？',
      answer: 'サンプルDBは 16.2 を使う。',
      others: ['サンプルDBを導入する手順。設定ファイルを置く。'],
    },
    {
      q: 'アップロードを止めたのはいつ？',
      answer: 'アップロードは2024年5月に止めた。',
      others: ['アップロードを止めたときは、再起動する。'],
    },
  ])(
    '$q は、同じ話題で答えを書いていないノートだけなら 0 件、答えを書いたノートがあればそれを返す',
    async ({ q, answer, others }) => {
      const s = setup();
      const token = s.user('alice').token();
      for (const markdown of others) await s.createNote(token, { title: '資料', markdown });
      await s.deliver();
      await s.embed();
      const search = () => s.searchFor({ q, match: 'hybrid' }, token);
      // 該当なしは、意味検索の障害（unavailable）と区別できる
      const none = await search();
      expect(none).toMatchObject({ results: [], nextCursor: null, semanticSearch: 'searched' });
      expect(none).not.toHaveProperty('semanticReason');

      const right = await s.createNote(token, { title: '資料', markdown: answer });
      await s.deliver();
      await s.embed();
      expect((await search()).results).toMatchObject([{ id: right, foundBy: 'semantic' }]);
      s.stopEmbedder();
      expect(await search()).toMatchObject({
        results: [],
        semanticSearch: 'unavailable',
        semanticReason: 'temporary',
      });
    },
  );

  it('決まった事実を尋ねる言葉でも、答えを書いていないノートを、語の一致では外さない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const markdown = 'よくある質問「山田花子はいつ生まれた？」は、答えを調べている。';
    const id = await s.createNote(token, { title: '質問', markdown });
    await s.deliver();
    await s.embed();
    const page = await s.searchFor({ q: '山田花子はいつ生まれた？', match: 'hybrid' }, token);
    expect(page.results).toMatchObject([{ id, foundBy: 'fulltext' }]);
  });

  it('統合した並びを limit 件ずつ返し、読み終えたら全文検索の上位の外を、統合した並びに出したノートを除いて返す。ページの間に漏れも重なりもない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const expected: string[] = [];
    // 全文検索の上位（50 件）の外にも一致するノートができるよう、二重を含むノートを 54 件と、意味だけで見つかるノートを 2 件、
    // 語は一致するが意味の遠い（全文検索の並びで最後の）ノートを 1 件作る。二重を含むノートのうち古い 4 件（全文検索の 51〜54 位）は
    // 意味検索では一番近くし（話題の違う語を含めない）、統合した並びに出るので、続きでは除く
    s.setNow(0);
    const lastByFulltext = await s.createNote(token, {
      title: 'カレーの作り方',
      markdown: 'カレーを鍋で煮込む。二重に味見する。カレー カレー 料理 鍋',
    });
    expected.push(lastByFulltext);
    for (let i = 0; i < 54; i++) {
      s.setNow(1 + i);
      const markdown = i < 4 ? `二重の確認 ${i}` : `二重の確認 ${i} 鍋`;
      expected.push(await s.createNote(token, { title: `手順 ${i}`, markdown }));
    }
    for (let i = 0; i < 2; i++) {
      s.setNow(60 + i);
      expected.push(
        await s.createNote(token, { title: `やり直し ${i}`, markdown: '重複を防いで再実行する' }),
      );
    }
    await s.deliver();
    await s.embed();

    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await s.searchFor(
        { q: '二重', match: 'hybrid', limit: '20', ...(cursor && { cursor }) },
        token,
      );
      expect(page.semanticSearch).toBe('searched');
      seen.push(...idsOf(page));
      sizes.push(page.results.length);
      cursor = page.nextCursor;
    } while (cursor !== null && sizes.length < 10);
    // 統合した並びは 56 件（全文検索の上位 50 件と、意味検索の上位 50 件の和）。読み終えたページは limit より少なくてよい
    expect(sizes).toEqual([20, 20, 16, 1]);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.toSorted()).toEqual(expected.toSorted());
    // 意味の遠いノートは意味検索の候補にならず、全文検索の 50 位の外なので、統合した並びのあとの続きで返す
    expect(seen.at(-1)).toBe(lastByFulltext);
  });

  it('統合した並びがいちばん長いときも、nextCursor は 4 KB までに収まり、条件と一緒に URL に載せて最後まで読める', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const expected: string[] = [];
    // 全文検索と意味検索の候補（50 件ずつ）が 1 件も重ならないようにする
    for (let i = 0; i < 55; i++) {
      s.setNow(i);
      const title = `カレーの作り方 ${i}`;
      const markdown = 'カレーを鍋で煮込む。二重に味見する。カレー カレー 料理 鍋';
      expected.push(await s.createNote(token, { title, markdown }));
    }
    for (let i = 0; i < 50; i++) {
      s.setNow(60 + i);
      const title = `やり直し ${i}`;
      expected.push(await s.createNote(token, { title, markdown: '重複を防いで再実行する' }));
    }
    await s.deliver();
    await s.embed();

    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null | undefined;
    do {
      const query = { q: '二重', match: 'hybrid', limit: '99', ...(cursor && { cursor }) };
      const page = await s.searchFor(query, token);
      seen.push(...idsOf(page));
      sizes.push(page.results.length);
      cursor = page.nextCursor;
      // 前段のプロキシが受け取る要求の行（nginx の初期値は 8 KB）に、200 文字の検索語やタグと一緒に収まる
      expect(cursor?.length ?? 0).toBeLessThan(4096);
    } while (cursor !== null && sizes.length < 10);
    expect(sizes).toEqual([99, 1, 5]);
    expect(seen.toSorted()).toEqual(expected.toSorted());
  });

  it('ブックマーク内のおすすめで 1 ページ目を読んだあと、そのページのノートのブックマークを外しても、同じ cursor の続きで残りのノートを返す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const ids: string[] = [];
    for (let i = 1; i <= 21; i++) {
      s.setNow(i);
      const id = await s.createNote(bob, { title: `週次点検 ${String(i).padStart(2, '0')}` });
      await s.bookmark(id, alice);
      ids.push(id);
    }
    await s.deliver();
    await s.embed();
    const query = { q: '週次点検', match: 'hybrid', scope: 'bookmarks' };

    const first = await s.searchFor(query, alice);
    expect(first.results).toHaveLength(20);
    const cursor = first.nextCursor ?? '';
    const rest = ids.filter((id) => !idsOf(first).includes(id));
    expect(idsOf(await s.searchFor({ ...query, cursor }, alice))).toEqual(rest);

    await s.unbookmark(idsOf(first)[0] ?? '', alice);
    const next = await s.searchFor({ ...query, cursor }, alice);
    expect(idsOf(next)).toEqual(rest);
    expect(next.nextCursor).toBeNull();
  });

  it('続きのページを読むときに最初のページと同じ並びを作れなければ（意味検索を使えなくなった・索引の世代が変わった）400 で、cursor を付けずに先頭から読み直せる', async () => {
    const s = setup();
    const token = s.user('alice').token();
    await notesOf(s, token);
    const query = { q: '二重', match: 'hybrid', limit: '1' };
    const { nextCursor } = await s.searchFor(query, token);
    const cursor = nextCursor ?? '';

    s.stopEmbedder();
    await expectProblem(
      await s.request(`/search?${new URLSearchParams({ ...query, cursor })}`, token),
      400,
      'BAD_REQUEST',
    );
    s.stopEmbedder(false);
    expect(idsOf(await s.searchFor({ ...query, cursor }, token))).toHaveLength(1);

    // モデルを替えると世代が変わる。新しい世代を作り終えるまでは、先頭から読むと全文検索だけで返す
    s.setModel({ ...topicModel, revision: '2' });
    await expectProblem(
      await s.request(`/search?${new URLSearchParams({ ...query, cursor })}`, token),
      400,
      'BAD_REQUEST',
    );
    const restarted = await s.searchFor(query, token);
    expect(restarted.semanticSearch).toBe('unavailable');
    expect(restarted.results.map((r) => r.foundBy)).toEqual(['fulltext']);
    await s.embed();
    expect((await s.searchFor(query, token)).semanticSearch).toBe('searched');
  });

  it('hybrid の cursor は hybrid でだけ、ほかの match の cursor はほかの match でだけ使える。q や絞り込みが違えば 400', async () => {
    const s = setup();
    const token = s.user('alice').token();
    await notesOf(s, token);
    const hybrid = (await s.searchFor({ q: '二重', match: 'hybrid', limit: '1' }, token))
      .nextCursor;
    const all = (await s.searchFor({ q: '二重', match: 'all', limit: '1' }, token)).nextCursor;
    const cases: [string | null, Record<string, string>][] = [
      [hybrid, { q: '二重', match: 'all' }],
      [hybrid, { q: '二重' }],
      [hybrid, { q: '重複', match: 'hybrid' }],
      // 語に分けると同じでも、埋め込む言葉が違えば意味検索の並びが違う
      [hybrid, { q: '二重 二重', match: 'hybrid' }],
      [hybrid, { q: '二重', match: 'hybrid', author: 'bob' }],
      [hybrid, { q: '二重', match: 'hybrid', scope: 'bookmarks' }],
      [all, { q: '二重', match: 'hybrid' }],
    ];
    for (const [cursor, query] of cases) {
      await expectProblem(
        await s.request(
          `/search?${new URLSearchParams({ ...query, cursor: cursor ?? '' })}`,
          token,
        ),
        400,
        'BAD_REQUEST',
      );
    }
  });

  it('推論サーバーが止まっていれば、同じ絞り込みと識別子の照合のまま全文検索だけで返し（semanticSearch: unavailable）、続きのページも全文検索だけで読む', async () => {
    const s = setup();
    const bob = s.user('bob');
    const token = s.user('alice').token();
    s.setNow(0);
    const older = await s.createNote(bob.token(), { title: 'ERR_42 二重 古い', markdown: '本文' });
    s.setNow(1);
    const newer = await s.createNote(bob.token(), {
      title: 'ERR_42 二重 新しい',
      markdown: '本文',
    });
    s.setNow(2);
    await s.createNote(bob.token(), { title: 'ERR_420 二重', markdown: '本文' });
    await s.createNote(token, { title: 'ERR_42 二重 alice', markdown: '本文' });
    await s.deliver();
    await s.embed();
    s.stopEmbedder();

    const query = { q: 'ERR_42 二重', match: 'hybrid', author: 'bob', limit: '1' };
    const first = await s.searchFor(query, token);
    expect(first.results.map((r) => [r.id, r.foundBy])).toEqual([[newer, 'fulltext']]);
    expect(first).toMatchObject({ semanticSearch: 'unavailable', semanticReason: 'temporary' });
    // 推論サーバーが戻っても、最初のページと同じ全文検索だけの並びで続きを読む
    s.stopEmbedder(false);
    const second = await s.searchFor({ ...query, cursor: first.nextCursor ?? '' }, token);
    expect(second).toMatchObject({
      nextCursor: null,
      semanticSearch: 'unavailable',
      semanticReason: 'continued',
    });
    expect(idsOf(second)).toEqual([older]);
  });

  it('意味検索も添付ファイルの検索も失敗して全文検索だけで返したとき、検索語をログに書かない', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    setupLogger({ contextLocalStorage: new AsyncLocalStorage() });
    const written = (['warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const s = setup();
    const token = s.user('alice').token();
    await notesOf(s, token);
    const query = { q: '二重 秘密の計画', match: 'hybrid', target: 'withAttachments' };
    const search = s.search.search.bind(s.search);
    s.search.search = async (q) => {
      if (q.target === 'withAttachments') throw new Error('索引を読めない');
      return search(q);
    };
    s.stopEmbedder();
    await s.searchFor(query, token);
    s.stopEmbedder(false);
    vi.spyOn(s.semantic, 'search').mockRejectedValue(
      new Error('Failed query: select … params: 秘密の計画'),
    );
    await s.searchFor(query, token);

    const lines = written.flatMap(({ mock }) => mock.calls.map(([line]) => String(line)));
    expect(lines.map((line) => JSON.parse(line).message).toSorted()).toEqual([
      '意味検索の索引を読めなかったので、おすすめの検索を全文検索だけで返した',
      '検索語を埋め込めなかったので、おすすめの検索を全文検索だけで返した',
      '添付ファイルの文字を含めて探せなかったので、題と本文だけで探した',
      '添付ファイルの文字を含めて探せなかったので、題と本文だけで探した',
    ]);
    expect(lines.join('\n')).not.toMatch(/秘密の計画|二重/);
  });

  it('意味検索の設定がなければ、hybrid はいつも全文検索だけで返し、semanticSearch: unavailable', async () => {
    const s = setup({ semanticSearch: false });
    const token = s.user('alice').token();
    const { both, fulltextOnly } = await notesOf(s, token);
    const page = await s.searchFor({ q: '二重', match: 'hybrid' }, token);
    expect(page.results.map((r) => [r.id, r.foundBy])).toEqual([
      [fulltextOnly, 'fulltext'],
      [both, 'fulltext'],
    ]);
    expect(page).toMatchObject({ semanticSearch: 'unavailable', semanticReason: 'notConfigured' });
  });

  it('意味が近くても、読めないノート（他人の非公開・ゴミ箱）と、公開し直して埋め込みがまだ前の版のノートは、意味検索で返さない', async () => {
    const s = setup();
    const bob = s.user('bob');
    const token = s.user('alice').token();
    const markdown = '重複して処理しないよう、印を確かめてから再実行する。';
    const mine = await s.createNote(token, { title: '自分の非公開', markdown });
    expect((await s.putVisibility(mine, token, 'private')).status).toBe(200);
    const others = await s.createNote(bob.token(), { title: 'bob の非公開', markdown });
    expect((await s.putVisibility(others, bob.token(), 'private')).status).toBe(200);
    const trashed = await s.createNote(token, { title: 'ゴミ箱', markdown });
    const republished = await s.createNote(token, { title: '公開し直す', markdown });
    await s.deliver();
    await s.embed();
    expect((await s.trash(trashed, token)).status).toBe(204);
    // 公開し直した版は意味の遠い本文。索引（全文）は新しい版にするが、埋め込みはまだ作らない
    expect(
      (await s.patch(`/notes/${republished}`, token, '0', { markdown: '会議室を予約する。' }))
        .status,
    ).toBe(200);
    expect((await s.publish(republished, token, '1')).status).toBe(200);
    await s.deliver();

    const admin = s.user('admin', { role: 'admin' }).token();
    expect(idsOf(await s.searchFor({ q: '二重に処理しない', match: 'hybrid' }, token))).toEqual([
      mine,
    ]);
    expect(idsOf(await s.searchFor({ q: '二重に処理しない', match: 'hybrid' }, admin))).toEqual([]);
  });

  it('hybrid は、題だけの検索（target が title）と更新順（sort が updated）では使えず、400', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const params: Record<string, string>[] = [
      { target: 'title' },
      { sort: 'updated' },
      { target: 'withAttachments', sort: 'updated' },
    ];
    for (const param of params) {
      await expectProblem(
        await s.request(
          `/search?${new URLSearchParams({ q: '二重', match: 'hybrid', ...param })}`,
          token,
        ),
        400,
        'BAD_REQUEST',
      );
    }
  });
});

describe('埋め込みの失敗があるときの match=hybrid', () => {
  const markdown = '重複して処理しないよう、印を確かめてから再実行する。';

  it('新しいモデルへの移行で 1 件だけ失敗し続けても、作り終えるまでは全文検索だけで返し、隔離したら残りを新しいモデルで探す。失敗したノートは全文検索で見つかる', async () => {
    const s = setup();
    const token = s.user('alice').token();
    s.setNow(0);
    const healthy = await s.createNote(token, { title: '正常な記事', markdown });
    const broken = await s.createNote(token, { title: '失敗する記事', markdown });
    await s.deliver();
    await s.embed();
    const query = { q: '二重の処理', match: 'hybrid' };
    expect(idsOf(await s.searchFor(query, token)).toSorted()).toEqual([healthy, broken].toSorted());

    // 新しいモデルでは、この記事だけ埋め込めない
    s.setModel({ ...topicModel, revision: '2' });
    s.rejectEmbeddingOf('失敗する記事');
    let states: string[] = [];
    for (let minute = 1; minute <= 16; minute++) {
      s.setNow(minute);
      const { state } = await s.embedOnce();
      states = [...states, state];
      expect((await s.searchFor(query, token)).semanticSearch).toBe(
        state === 'ready' ? 'searched' : 'unavailable',
      );
    }
    expect(states.at(-2)).toBe('building');
    expect(states.at(-1)).toBe('ready');

    // 前のモデルの節は使わないので、失敗した記事は意味検索では見つからない
    expect(idsOf(await s.searchFor(query, token))).toEqual([healthy]);
    const byWord = await s.searchFor({ q: '失敗する記事', match: 'hybrid' }, token);
    expect(byWord.results.map((r) => [r.id, r.foundBy])).toContainEqual([broken, 'fulltext']);
  });

  it('推論サーバーが長く止まっても、1 回に 2 度だけ試して失敗に数えず、おすすめの検索は全文検索だけで返す。直れば続きから作る', async () => {
    const s = setup();
    const token = s.user('alice').token();
    s.setNow(0);
    const ids = [
      await s.createNote(token, { title: '二重の処理 1', markdown }),
      await s.createNote(token, { title: '二重の処理 2', markdown }),
    ];
    await s.deliver();
    s.stopEmbedder();
    const calls = s.embedded.length;
    for (let minute = 1; minute <= 30; minute++) {
      s.setNow(minute);
      await expect(s.embedOnce()).rejects.toThrow('推論サーバーが止まっている');
    }
    expect(s.embedded).toHaveLength(calls + 30 * 2);
    const query = { q: '二重', match: 'hybrid' };
    const fallback = await s.searchFor(query, token);
    expect(fallback.semanticSearch).toBe('unavailable');
    expect(idsOf(fallback).toSorted()).toEqual(ids.toSorted());

    s.stopEmbedder(false);
    expect(await s.embedOnce()).toEqual({ embedded: 2, failed: [], state: 'ready' });
    expect((await s.searchFor(query, token)).semanticSearch).toBe('searched');
  });
});

describe('GET /search のキャッシュ', () => {
  it('自分の非公開ノートも返す読む人ごとの結果なので、共有のキャッシュに残させない', async () => {
    const s = setup();
    const res = await s.request('/search?q=a', s.user('alice').token());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});
