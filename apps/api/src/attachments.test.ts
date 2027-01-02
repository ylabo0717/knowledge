import { createHash } from 'node:crypto';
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
import {
  AVATAR_MAX_BYTES,
  DEFAULT_ATTACHMENT_TEXT_LIMIT,
  IMAGE_EDITING_MAX_LENGTH,
  IMAGE_MAX_BYTES,
  MIB,
} from '@knowledge/contract';
import {
  CONTENT_TEXT_MAX,
  deleteUnusedAttachments,
  INITIAL_SITE_SETTINGS,
  OPEN_RANGE_MAX,
  type SiteSettings,
  type TokenScope,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { AppDeps } from './context.js';
import { seenTarget, startOrder, trashDraft } from './testing.js';

const now = new Date('2026-11-28T10:00:00+09:00');
const MINUTE_MS = 60 * 1000;

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

/** PNG の先頭の 8 バイト。中身はこれで PNG と見分ける */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/**
 * size バイトの PNG。署名のあとに IHDR・IDAT・IEND のチャンク（長さ・種類・中身・CRC）を並べ、IDAT の長さで大きさを合わせる。
 * 中身と CRC は 0（API は描かず、チャンクを最後までたどれるかだけを見る）
 */
const pngBytes = (size = 64) => {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes.set(PNG_SIGNATURE);
  const chunk = (at: number, type: string, length: number) => {
    view.setUint32(at, length);
    bytes.set(ascii(type), at + 4);
    return at + 12 + length;
  };
  const idat = chunk(PNG_SIGNATURE.length, 'IHDR', 13);
  chunk(chunk(idat, 'IDAT', size - idat - 24), 'IEND', 0);
  return bytes;
};
const png = (name = '図.png', size = 64) => new File([pngBytes(size)], name, { type: 'image/png' });
/** 大きさ size の PDF（先頭だけ PDF で、あとは空白） */
const pdf = (name = '資料.pdf', size = 64) => {
  const bytes = new Uint8Array(size).fill(0x20);
  bytes.set(ascii('%PDF-1.7\n'));
  return new File([bytes], name, { type: 'application/pdf' });
};

/** 映像のトラックが 1 つの MP4（640×360）。mdat の中身は data。描ける映像ではない */
const mp4 = (data = '0123456789', name = '操作.mp4') => {
  const box = (type: string, ...payload: number[][]): number[] => {
    const size = payload.reduce((total, part) => total + part.length, 8);
    return [size >>> 24, (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff].concat(
      ascii(type),
      ...payload,
    );
  };
  const zeros = (length: number) => new Array<number>(length).fill(0);
  const tkhd = box('tkhd', zeros(76), [640 >> 8, 640 & 0xff, 0, 0, 360 >> 8, 360 & 0xff, 0, 0]);
  const hdlr = box('hdlr', zeros(8), ascii('vide'), zeros(13));
  const moov = box(
    'moov',
    box('trak', tkhd, box('mdia', hdlr)),
    box('udta', ascii('+35.1+139.2/')),
  );
  const bytes = [...box('ftyp', ascii('isom'), zeros(4)), ...moov, ...box('mdat', ascii(data))];
  return new File([Uint8Array.from(bytes)], name, { type: 'video/mp4' });
};

/** 印 marker と中身 payload の JPEG のセグメント */
const jpegSegment = (marker: number, payload: string) => [
  0xff,
  marker,
  0,
  payload.length + 2,
  ...ascii(payload),
];
/** 位置情報（GPS の IFD に緯度 35 度）を持つ Exif の APP1 */
const gpsExif = jpegSegment(
  0xe1,
  'Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x88\x25\0\x04\0\0\0\x01\0\0\0\x1a\0\0\0\0' +
    '\0\x01\0\x02\0\x05\0\0\0\x03\0\0\0\x2c\0\0\0\0' +
    '\0\0\0\x23\0\0\0\x01\0\0\0\0\0\0\0\x01\0\0\0\0\0\0\0\x01',
);
/** JFIF（APP0） */
const jfif = jpegSegment(0xe0, 'JFIF\0\x01\x02\0\0\x01\0\x01\0\0');
/** JPEG の画像のデータ（量子化表・フレーム・スキャン）と EOI */
const jpegImage = [
  ...jpegSegment(0xdb, `\0${'\x01'.repeat(64)}`),
  ...jpegSegment(0xc0, '\x08\0\x10\0\x10\x01\x01\x11\0'),
  ...jpegSegment(0xda, '\x01\x01\0\0\x3f\0'),
  0x12,
  0xff,
  0x00,
  0x34,
  0xff,
  0xd9,
];

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く */
function setup(overrides: Pick<AppDeps, 'staticHtml'> = {}) {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const notes = new MemoryNoteRepository(users);
  const attachments = new MemoryAttachmentRepository([], users.storageCleanups);
  const siteSettings = new MemorySiteSettingsRepository(users);
  const storage = new MemoryObjectStorage();
  const comments = new MemoryCommentRepository(users);
  const suggestions = new MemorySuggestionRepository(users, notes);
  const peerReviews = new MemoryPeerReviewRepository(users, notes, suggestions);
  const linkCards = new MemoryLinkCardRepository(users.storageCleanups);
  const settingGroups = new MemorySettingGroupRepository(users);
  let current = now;
  const app = createApp({
    notes,
    attachments,
    storage,
    storageCleanups: users.storageCleanups,
    search: new MemorySearchIndex(users),
    outbox: new MemoryEventOutbox([]),
    jobs: { lastCompletedAt: async () => null },
    feed: new MemoryFeedRepository(),
    linkCards,
    likes: new MemoryLikeRepository(),
    bookmarks: new MemoryBookmarkRepository(),
    books: new MemoryBookRepository(users),
    manual: new MemoryManualRepository(),
    follows: new MemoryFollowRepository(users),
    comments,
    suggestions,
    reviews: new MemoryReviewRepository(users, notes, suggestions),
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
    siteSettings,
    adminEmails: new Set<string>(),
    settingGroups,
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
        headings: [],
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
      }),
    },
    secrets: { scan: async () => ({ findings: [], complete: true }) },
    ...overrides,
  });

  /** ユーザーを作る。token と session は、そのユーザーとしての認証のヘッダーを返す */
  const user = (handle: string) => {
    const id = users.insert({ handle, displayName: `${handle} さん` });
    const token = (scopes: TokenScope[] = ['notes:write']) => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId: id, scopes, expiresAt: null, revokedAt: null });
      return { authorization: `Bearer ${secret}` };
    };
    const session = async () => ({
      cookie: `${SESSION_COOKIE}=${await sessions.create({ userId: id, expiresAt: new Date(current.getTime() + 86_400_000) })}`,
    });
    return { id, token, session };
  };

  /** 管理者が、画像でないファイルの上限と、1 人の合計の上限を変える */
  const setSettings = async (changed: Partial<SiteSettings>) =>
    siteSettings.update({ ...INITIAL_SITE_SETTINGS, ...changed }, await siteSettings.get(), {
      actorId: null,
      action: 'settings.changed',
      targetId: null,
      detail: null,
      at: now,
    });

  /** multipart/form-data の file にファイル（か文字列）を入れて POST /attachments に送る */
  const upload = (headers: Record<string, string>, file: File | string) => {
    const form = new FormData();
    form.append('file', file);
    return app.request('/api/v1/attachments', { method: 'POST', headers, body: form });
  };

  /** アップロードして、本文に貼る URL を返す */
  const uploaded = async (headers: Record<string, string>, file = png()) => {
    const res = await upload(headers, file);
    expect(res.status).toBe(201);
    return ((await res.json()) as { url: string }).url;
  };

  /** JSON の本文を送る */
  const send = (method: string, path: string, headers: Record<string, string>, body: object) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  /** ノートを作り、その ID を返す。まだ公開しない */
  const createNote = async (headers: Record<string, string>, body: object) => {
    const res = await send('POST', '/notes', headers, body);
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };

  /** バージョン番号 version のノートを公開する */
  const publish = async (headers: Record<string, string>, id: string, version: number) => {
    const res = await send(
      'POST',
      `/notes/${id}/publish`,
      { ...headers, 'if-match': `${version}` },
      JSON.parse(await seenTarget(app, id, headers)),
    );
    expect(res.status).toBe(200);
  };

  /** 時計を at に進める */
  const setNow = (at: Date) => {
    current = at;
  };

  return {
    clean: () =>
      deleteUnusedAttachments({
        notes,
        attachments,
        comments,
        peerReviews,
        settingGroups,
        clock: { now: () => current },
      }),
    setSettings,
    app,
    user,
    upload,
    uploaded,
    send,
    createNote,
    publish,
    storage,
    attachments,
    linkCards,
    tokens,
    setNow,
  };
}

/** 応答の状態。ファイルは受け取り終えるまでを同時に送る 1 件と数えるので、本文も読む */
const statusOf = async (res: Response) => {
  await res.arrayBuffer();
  return res.status;
};

const expectProblem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(await res.json()).toMatchObject({ type: 'about:blank', status, code });
};

describe('POST /attachments', () => {
  it('書いた人（X-Knowledge-Writer）が、いまログインしている人と違えば 409 で断り、ファイルもノートも作らない', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = await s.user('bob').session();
    const asAlice = { ...bob, 'x-knowledge-writer': alice.id, 'sec-fetch-site': 'same-origin' };
    await expectProblem(await s.upload(asAlice, png()), 409, 'OTHER_USER');
    await expectProblem(
      await s.send('POST', '/notes', asAlice, { title: '題' }),
      409,
      'OTHER_USER',
    );
    const drafts = await s.app.request('/api/v1/me/notes', { headers: bob });
    expect(await drafts.json()).toMatchObject({ notes: [] });

    const own = { ...(await alice.session()), 'x-knowledge-writer': alice.id };
    await s.createNote(own, { title: '題', markdown: '' });
  });

  it('画像を 201 で受け取り、ID・元のファイル名・中身から見分けた種類・大きさと、本文に貼る URL を返す', async () => {
    const s = setup();
    const res = await s.upload(s.user('alice').token(), png('スクリーンショット 1.png', 100));

    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string };
    expect(body).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      filename: 'スクリーンショット 1.png',
      contentType: 'image/png',
      size: 100,
      url: `/files/${body.id}/${encodeURIComponent('スクリーンショット')}%201.png`,
    });
    expect(await s.storage.head(`attachments/${body.id}`)).toMatchObject({ size: 100 });
  });

  it('種類は中身で見分け、拡張子と送られた Content-Type は信じない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const disguised = new File([pngBytes()], 'memo.txt', { type: 'text/plain' });
    expect(await (await s.upload(alice, disguised)).json()).toMatchObject({
      filename: 'memo.txt',
      contentType: 'image/png',
    });

    for (const file of [
      // 先頭は PNG でも、途中で切れていて位置情報などを除ききれない
      new File([pngBytes().subarray(0, 40)], 'cut.png', { type: 'image/png' }),
      // 制御文字を含むのでテキストでもない
      new File([Uint8Array.from([0x4d, 0x5a, 0x90, 0, 3, 0])], 'tool.exe', {
        type: 'application/octet-stream',
      }),
    ]) {
      await expectProblem(await s.upload(alice, file), 415, 'UNSUPPORTED_MEDIA_TYPE');
    }
    // HEIC の写真は、JPEG で書き出してもらえるよう、ほかの種類と分けて断る
    const heic = new File([Uint8Array.from([0, 0, 0, 16]), 'ftypheic\0\0\0\0'], 'IMG_0001.heic');
    await expectProblem(await s.upload(alice, heic), 415, 'HEIC_NOT_SUPPORTED');
    // PNG と偽った文字と SVG はテキストとして受け付け、画像にはしない
    for (const file of [
      new File(['PNG ではない文字'], 'fake.png', { type: 'image/png' }),
      new File(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], 'a.svg', {
        type: 'image/svg+xml',
      }),
    ]) {
      expect(await (await s.upload(alice, file)).json()).toMatchObject({
        contentType: 'text/plain',
      });
    }
  });

  it('PDF・テキスト（CSV）も受け付け、本文に書く URL を返す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const res = await s.upload(alice, pdf('設計 (案).pdf'));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string };
    expect(body).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      filename: '設計 (案).pdf',
      contentType: 'application/pdf',
      size: 64,
      url: `/files/${body.id}/${encodeURIComponent('設計')}%20%28${encodeURIComponent('案')}%29.pdf`,
    });
    const csv = new File([Uint8Array.from([0x82, 0xa0, 0x2c, 0x31, 0x0d, 0x0a])], '表.csv', {
      type: 'text/csv',
    });
    expect(await (await s.upload(alice, csv)).json()).toMatchObject({
      filename: '表.csv',
      contentType: 'text/plain',
      size: 6,
    });
  });

  it('JPEG の位置情報（Exif）を除いて保存し、/files はその中身を返す。応答の大きさと記録の SHA-256 も保存した中身のもの', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const photo = Uint8Array.from([0xff, 0xd8, ...jfif, ...gpsExif, ...jpegImage]);
    const res = await s.upload(alice, new File([photo], 'photo.jpg', { type: 'image/jpeg' }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; url: string; size: number };

    const stored = Uint8Array.from([0xff, 0xd8, ...jfif, ...jpegImage]);
    const file = await s.app.request(body.url, { headers: alice });
    expect(file.headers.get('content-type')).toBe('image/jpeg');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(stored);
    expect(body.size).toBe(stored.byteLength);
    expect(await s.attachments.findById(body.id)).toMatchObject({
      size: stored.byteLength,
      sha256: createHash('sha256').update(stored).digest('hex'),
    });
  });

  // 数十 MiB を組み立てて送るので、混んだ CI では既定の 5 秒に近づく。
  // 上限は止まったテストを見つけるためだけに置き、速さは比べない
  it(`画像は ${IMAGE_MAX_BYTES} バイトまで受け取り、超えれば 413。画像でないファイルはそれより大きくても受け取る。JSON の本文の上限（1 MiB）には掛からない`, {
    timeout: 60_000,
  }, async () => {
    const s = setup();
    const alice = s.user('alice').token();
    expect((await s.upload(alice, png('2MiB.png', 2 * 1024 * 1024))).status).toBe(201);
    expect((await s.upload(alice, png('max.png', IMAGE_MAX_BYTES))).status).toBe(201);
    await expectProblem(
      await s.upload(alice, png('over.png', IMAGE_MAX_BYTES + 1)),
      413,
      'PAYLOAD_TOO_LARGE',
    );
    expect((await s.upload(alice, pdf('big.pdf', IMAGE_MAX_BYTES + 1))).status).toBe(201);
  });

  it('画像でないファイルは、管理者が決めた上限までを受け取り、超えれば 413 でいまの上限を添える。画像の上限は変わらない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    expect((await s.upload(alice, pdf('既定.pdf', 3 * MIB))).status).toBe(201);
    await s.setSettings({ fileMaxMib: 2 });
    expect((await s.upload(alice, pdf('ちょうど.pdf', 2 * MIB))).status).toBe(201);
    const over = await s.upload(alice, pdf('超える.pdf', 2 * MIB + 1));
    expect(await over.clone().json()).toMatchObject({ data: { fileMaxMib: 2 } });
    await expectProblem(over, 413, 'PAYLOAD_TOO_LARGE');
    expect((await s.upload(alice, png('画像.png', 3 * MIB))).status).toBe(201);
    await s.setSettings({ fileMaxMib: 4 });
    expect((await s.upload(alice, pdf('上げた後.pdf', 3 * MIB))).status).toBe(201);
  });

  it('アップロードして残っているファイルの合計が、管理者が決めた 1 人あたりの上限を超えるなら 409 で、上限といまの合計を添える。上限を外せば受け取る', async () => {
    const s = setup();
    const member = s.user('alice');
    const alice = member.token();
    await s.setSettings({ uploadQuotaGib: 1 });
    expect((await s.upload(alice, pdf('1.pdf'))).status).toBe(201);
    const GIB = 1024 ** 3;
    await s.attachments.storageCleanups.reserve('attachments/big', now);
    await s.attachments.create({
      id: 'big',
      uploaderId: member.id,
      storageKey: 'attachments/big',
      filename: 'big.pdf',
      contentType: 'application/pdf',
      size: GIB - 64,
      sha256: 'ab'.repeat(32),
      imageSize: null,
      createdAt: now,
    });
    const over = await s.upload(alice, pdf('2.pdf'));
    expect(await over.clone().json()).toMatchObject({
      data: { uploadQuotaGib: 1, usedBytes: GIB },
    });
    await expectProblem(over, 409, 'UPLOAD_QUOTA_EXCEEDED');
    expect((await s.upload(s.user('bob').token(), pdf('b.pdf'))).status).toBe(201);
    await s.setSettings({ uploadQuotaGib: null });
    expect((await s.upload(alice, pdf('2.pdf'))).status).toBe(201);
  });

  it('本文の長さが、編集を添えた画像と、画像でないファイルの上限の大きいほうと区切りの分を超えれば、読まずに 413', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const sent = async (length: number) => {
      const request = new Request('http://localhost/api/v1/attachments', {
        method: 'POST',
        headers: {
          ...alice,
          'content-type': 'multipart/form-data; boundary=x',
          'content-length': String(length),
        },
        body: 'x',
      });
      const res = await s.app.request(request);
      return { res, read: request.bodyUsed };
    };
    const margin = 64 * 1024;
    for (const [fileMaxMib, max] of [
      // 編集は UTF-8 で 1 字 3 バイトまで
      [1, IMAGE_MAX_BYTES + IMAGE_EDITING_MAX_LENGTH * 3],
      [300, 300 * 1024 * 1024],
    ] as const) {
      await s.setSettings({ fileMaxMib });
      expect((await sent(max + margin)).res.status).not.toBe(413);
      const { res, read } = await sent(max + margin + 1);
      expect(read).toBe(false);
      expect(await res.clone().json()).toMatchObject({ data: { fileMaxMib } });
      await expectProblem(res, 413, 'PAYLOAD_TOO_LARGE');
    }
  });

  it('ログインもトークンも使えなければ、本文を読まずに 401', async () => {
    const s = setup();
    const unauthenticated: Record<string, string>[] = [
      {},
      { authorization: 'Bearer no-such-token' },
      { cookie: `${SESSION_COOKIE}=no-such-session` },
    ];
    for (const headers of unauthenticated) {
      let read = false;
      const body = new ReadableStream(
        {
          pull(controller) {
            read = true;
            controller.close();
          },
        },
        // 読まれるまで中身を作らない
        { highWaterMark: 0 },
      );
      const res = await s.app.request('/api/v1/attachments', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'multipart/form-data; boundary=x' },
        body,
        duplex: 'half',
      } as RequestInit);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      await expectProblem(res, 401, 'UNAUTHORIZED');
      expect(read).toBe(false);
    }
  });

  it('file がないか、ファイルでないか、ファイル名が 255 文字を超えるか「.」「..」（url で開けない）なら 400', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    await expectProblem(
      await s.app.request('/api/v1/attachments', {
        method: 'POST',
        headers: alice,
        body: new FormData(),
      }),
      400,
      'BAD_REQUEST',
    );
    await expectProblem(await s.upload(alice, 'ファイルではない文字'), 400, 'BAD_REQUEST');
    await expectProblem(await s.upload(alice, png(`${'a'.repeat(252)}.png`)), 400, 'BAD_REQUEST');
    for (const name of ['.', '..']) {
      await expectProblem(await s.upload(alice, png(name)), 400, 'BAD_REQUEST');
    }
    expect((await s.upload(alice, png(`${'a'.repeat(251)}.png`))).status).toBe(201);
  });

  it('トークンがなければ 401、読み取りだけのトークンは 403。ログインのセッションと書き込みのトークンで送れる', async () => {
    const s = setup();
    const alice = s.user('alice');
    await expectProblem(
      await s.upload({ 'sec-fetch-site': 'same-origin' }, png()),
      401,
      'UNAUTHORIZED',
    );
    await expectProblem(await s.upload(alice.token(['notes:read']), png()), 403, 'FORBIDDEN');
    // 画面は同じオリジンから送る（CSRF の確かめは下のテスト）
    const session = { ...(await alice.session()), 'sec-fetch-site': 'same-origin' };
    expect((await s.upload(session, png())).status).toBe(201);
  });

  it('ログインのセッションでは、ほかのサイトからの送信を 403 で断り、同じオリジンの画面（Sec-Fetch-Site: same-origin）からは受け取る', async () => {
    const s = setup();
    const session = await s.user('alice').session();
    await expectProblem(
      await s.upload({ ...session, origin: 'https://evil.example' }, png()),
      403,
      'FORBIDDEN',
    );
    expect((await s.upload({ ...session, 'sec-fetch-site': 'same-origin' }, png())).status).toBe(
      201,
    );
  });
});

describe('編集した画像の、もとの画像と編集', () => {
  const edits = [
    { tool: 'text', color: 'red', at: { x: 10, y: 20.5 }, text: '隠した名前' },
    { tool: 'place', mark: { id: 0, tool: 'text', color: 'red', at: { x: 1, y: 2 }, text: '名' } },
    { tool: 'blur', area: { x: 0, y: 0, width: 30, height: 20 }, strength: 'strong' },
    { tool: 'style', id: 2, style: { strength: 'strongest' } },
    { tool: 'crop', area: { x: 0, y: 0, width: 40, height: 40 } },
  ];
  const editing = { edits, scale: '50', type: 'image/png' };
  /** ログインした画面からの要求 */
  const signIn = async (user: { session: () => Promise<{ cookie: string }> }) => ({
    ...(await user.session()),
    'sec-fetch-site': 'same-origin',
  });
  const idOf = (url: string) => url.split('/')[2] ?? '';
  const sendEdited = async (
    s: ReturnType<typeof setup>,
    headers: Record<string, string>,
    input: string,
  ) => {
    const form = new FormData();
    form.append('file', png('編集.png'));
    form.append('editing', input);
    return s.app.request('/api/v1/attachments', { method: 'POST', headers, body: form });
  };
  const readEditing = (s: ReturnType<typeof setup>, headers: Record<string, string>, id: string) =>
    s.app.request(`/api/v1/attachments/${id}/editing`, { headers });
  const edited = async () => {
    const s = setup();
    const alice = s.user('alice');
    const session = await signIn(alice);
    const sourceUrl = await s.uploaded(session);
    const sourceId = idOf(sourceUrl);
    const res = await sendEdited(s, session, JSON.stringify({ ...editing, sourceId }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; url: string };
    return { s, alice, session, sourceUrl, sourceId, body };
  };

  it('アップロードした本人には、もとの画像の URL と編集をそのまま返す', async () => {
    const { s, session, sourceUrl, sourceId, body } = await edited();
    const res = await readEditing(s, session, body.id);
    expect(await res.json()).toEqual({ editing: { ...editing, sourceUrl } });
    // 編集していない画像と、ない ID は、区別せずに null
    for (const id of [sourceId, crypto.randomUUID(), 'x']) {
      expect(await (await readEditing(s, session, id)).json()).toEqual({ editing: null });
    }
  });

  it('強さを選べるようになる前のぼかしは、標準の強さにして返す', async () => {
    const s = setup();
    const session = await signIn(s.user('alice'));
    const sourceId = idOf(await s.uploaded(session));
    const blur = { tool: 'blur', area: { x: 0, y: 0, width: 30, height: 20 } };
    const sent = await sendEdited(
      s,
      session,
      JSON.stringify({ ...editing, sourceId, edits: [blur] }),
    );
    const { id } = (await sent.json()) as { id: string };
    expect(await (await readEditing(s, session, id)).json()).toMatchObject({
      editing: { edits: [{ ...blur, strength: 'normal' }] },
    });
  });

  it('公開したノートで編集した画像を読める人にも、もとの画像があることを知らせず、もとの画像も返さない。トークンからは読めない', async () => {
    const { s, alice, session, sourceUrl, body } = await edited();
    const id = await s.createNote(session, {
      title: '手順',
      markdown: `![画面](${body.url})`,
      visibility: 'public',
    });
    await s.publish(session, id, 0);
    const reader = await signIn(s.user('bob'));
    expect((await s.app.request(body.url, { headers: reader })).status).toBe(200);
    expect(await (await readEditing(s, reader, body.id)).json()).toEqual({ editing: null });
    expect((await s.app.request(sourceUrl, { headers: reader })).status).toBe(404);
    const details = await s.app.request(`/api/v1/attachments/${body.id}`, { headers: reader });
    expect(await details.text()).not.toContain(idOf(sourceUrl));
    await expectProblem(await readEditing(s, alice.token(), body.id), 403, 'FORBIDDEN');
    expect((await readEditing(s, {}, body.id)).status).toBe(401);
  });

  it('ほかの人の画像をもとにした編集は捨て、画像だけを受け取る', async () => {
    const { s, sourceId } = await edited();
    const bob = await signIn(s.user('bob'));
    const res = await sendEdited(s, bob, JSON.stringify({ ...editing, sourceId }));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(await (await readEditing(s, bob, id)).json()).toEqual({ editing: null });
  });

  it.each([
    ['JSON でない', () => '{'],
    ['もとの画像がない', () => JSON.stringify(editing)],
    [
      '知らない編集',
      (sourceId: string) => JSON.stringify({ ...editing, sourceId, edits: [{ tool: 'erase' }] }),
    ],
    [
      '大きすぎる座標',
      (sourceId: string) =>
        JSON.stringify({
          ...editing,
          sourceId,
          edits: [{ tool: 'blur', area: { x: 0, y: 0, width: 1e9, height: 1 } }],
        }),
    ],
    [
      '保存できない文字入り',
      (sourceId: string) =>
        JSON.stringify({
          ...editing,
          sourceId,
          edits: [{ tool: 'text', color: 'red', at: { x: 1, y: 2 }, text: 'a\u0000' }],
        }),
    ],
    [
      '長すぎる',
      (sourceId: string) => JSON.stringify({ ...editing, sourceId, pad: 'x'.repeat(1_000_000) }),
    ],
  ])('編集が%sなら、何も置かずに 400', async (_, input) => {
    const s = setup();
    const session = await signIn(s.user('alice'));
    const sourceId = idOf(await s.uploaded(session));
    expect((await sendEdited(s, session, input(sourceId))).status).toBe(400);
    expect(await s.attachments.listIds(null, 10)).toEqual([sourceId]);
  });
});

describe('アップロード用の一時 URL', () => {
  /** トークンで URL を発行し、応答を返す */
  const issueUrl = async (s: ReturnType<typeof setup>, headers: Record<string, string>) => {
    const res = await s.app.request('/api/v1/attachments/upload-urls', { method: 'POST', headers });
    expect(res.status).toBe(201);
    return (await res.json()) as { url: string; expiresAt: string; fileMaxMib: number };
  };

  /** curl と同じく、認証のヘッダーも Origin も付けずに、url へファイルを送る */
  const uploadTo = (s: ReturnType<typeof setup>, url: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return s.app.request(new URL(url).pathname, { method: 'POST', body: form });
  };

  it('書き込みのトークンに、画面のオリジンの URL と 10 分後の期限を返す。同じ URL に何度でも、トークンなしで送れる', async () => {
    const s = setup();
    const alice = s.user('alice');
    const token = alice.token();
    const { url, expiresAt, fileMaxMib } = await issueUrl(s, token);
    expect(url).toMatch(
      /^https:\/\/knowledge\.example\.com\/api\/v1\/attachments\/uploads\/[\w-]{43}$/,
    );
    expect(new Date(expiresAt)).toEqual(new Date(now.getTime() + 10 * MINUTE_MS));
    expect(fileMaxMib).toBe(100);

    for (const file of [png('a.png'), pdf('資料.pdf')]) {
      const res = await uploadTo(s, url, file);
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string; url: string };
      expect(body.url).toBe(`/files/${body.id}/${encodeURIComponent(file.name)}`);
      expect((await s.attachments.findById(body.id))?.uploaderId).toBe(alice.id);
      expect((await s.app.request(body.url, { headers: token })).status).toBe(200);
    }
  });

  it('URL をいくつ使っても、同時に受け取るのは、同じ人の分は 3 件まで。大きなファイルが途中で止まっていても、ほかの人は待たない', async () => {
    const s = setup();
    const reading = startOrder();
    const finish = new Map<string, () => void>();
    const settle = async () => {
      for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    };
    /** 新しい URL へ、finish を呼ぶまで届き終わらない本文を送る */
    const send = async (name: string, headers: Record<string, string>, length?: number) => {
      const { url } = await issueUrl(s, headers);
      const body = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            reading.add(name);
            await new Promise<void>((resolve) => finish.set(name, resolve));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const init = { method: 'POST', body, duplex: 'half' };
      const sent = s.app.request(new URL(url).pathname, {
        ...init,
        headers: {
          'content-type': 'multipart/form-data; boundary=x',
          ...(length === undefined ? {} : { 'content-length': `${length}` }),
        },
      });
      await settle();
      return { sent };
    };
    const alice = s.user('alice');
    const [bob, carol] = [s.user('bob').token(), s.user('carol').token()];
    const all = [];
    // トークンを分けても、同じ人の分として数える
    for (const name of ['a1', 'a2', 'a3', 'a4']) all.push(await send(name, alice.token(), MIB));
    expect(reading.names).toEqual(['a1', 'a2', 'a3']);
    const large = IMAGE_MAX_BYTES + MIB;
    for (const name of ['b1', 'b2', 'b3', 'b4']) all.push(await send(name, bob, large));
    // 長さを示さないもの
    for (const name of ['c1', 'c2', 'c3']) all.push(await send(name, carol));
    await reading.reached(9);
    expect(reading.names.slice(3).sort()).toEqual(['b1', 'b2', 'b3', 'c1', 'c2', 'c3']);

    finish.get('a1')?.();
    finish.get('b1')?.();
    await reading.reached(11);
    expect(reading.names.slice(9).sort()).toEqual(['a4', 'b4']);
    for (const done of finish.values()) done();
    for (const { sent } of all) expect((await sent).status).toBe(400);
  });

  it('期限を過ぎた URL と、ない URL は 404 UPLOAD_URL_NOT_FOUND。本文は読まない', async () => {
    const s = setup();
    const { url } = await issueUrl(s, s.user('alice').token());
    s.setNow(new Date(now.getTime() + 10 * MINUTE_MS - 1));
    expect((await uploadTo(s, url, png())).status).toBe(201);
    s.setNow(new Date(now.getTime() + 10 * MINUTE_MS));
    await expectProblem(await uploadTo(s, url, png()), 404, 'UPLOAD_URL_NOT_FOUND');

    // 手続きの照合は末尾の / を見ないので、付けても先に確かめる
    for (const secret of ['none', 'none/', 'none//']) {
      const request = new Request(`${new URL(url).origin}/api/v1/attachments/uploads/${secret}`, {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=x' },
        body: 'x',
      });
      await expectProblem(await s.app.request(request), 404, 'UPLOAD_URL_NOT_FOUND');
      expect(request.bodyUsed).toBe(false);
    }
  });

  it('発行に使ったトークンを失効させると、期限の前でも 404', async () => {
    const s = setup();
    const alice = s.user('alice');
    const revoked = await issueUrl(s, alice.token());
    for (const { id } of await s.tokens.listActive(alice.id)) {
      await s.tokens.revoke(alice.id, id, now);
    }
    await expectProblem(await uploadTo(s, revoked.url, png()), 404, 'UPLOAD_URL_NOT_FOUND');
  });

  it('画面のログインのセッションでは発行できず 403。ログインしていなければ 401', async () => {
    const s = setup();
    // 画面からの要求と同じにして、ほかのサイトからのフォームの確かめ（これも 403）は通す
    const issue = (headers: Record<string, string>) =>
      s.app.request('/api/v1/attachments/upload-urls', {
        method: 'POST',
        headers: { ...headers, 'sec-fetch-site': 'same-origin' },
      });
    await expectProblem(await issue(await s.user('alice').session()), 403, 'FORBIDDEN');
    await expectProblem(await issue({}), 401, 'UNAUTHORIZED');
  });

  it('URL の秘密の値は、API のトークンとしては使えない', async () => {
    const s = setup();
    const { url } = await issueUrl(s, s.user('alice').token());
    const secret = url.split('/').at(-1) ?? '';
    const res = await s.upload({ authorization: `Bearer ${secret}` }, png());
    await expectProblem(res, 401, 'UNAUTHORIZED');
  });

  it('種類と大きさの上限は POST /attachments と同じ', async () => {
    const s = setup();
    const { url } = await issueUrl(s, s.user('alice').token());
    const exe = new File([new Uint8Array([0x4d, 0x5a, 0x90, 0])], 'tool.exe');
    await expectProblem(await uploadTo(s, url, exe), 415, 'UNSUPPORTED_MEDIA_TYPE');
    const large = png('大きい.png', IMAGE_MAX_BYTES + 1);
    await expectProblem(await uploadTo(s, url, large), 413, 'PAYLOAD_TOO_LARGE');
    expect((await uploadTo(s, url, png('ちょうど.png', IMAGE_MAX_BYTES))).status).toBe(201);
    // 管理者が変えた上限も、発行済みの URL にすぐ効く
    await s.setSettings({ fileMaxMib: 2 });
    expect((await uploadTo(s, url, pdf('ちょうど.pdf', 2 * MIB))).status).toBe(201);
    const over = await uploadTo(s, url, pdf('超える.pdf', 2 * MIB + 1));
    expect(await over.clone().json()).toMatchObject({ data: { fileMaxMib: 2 } });
    await expectProblem(over, 413, 'PAYLOAD_TOO_LARGE');
  });
});

describe('GET /attachments/{id}', () => {
  const read = (id: string) =>
    ({
      status: 'read',
      text: '1 ページ目\n\n2 ページ目',
      pdf: {
        pageCount: 2,
        cover: {
          storageKey: `attachments/${id}/cover.webp`,
          contentType: 'image/webp',
          width: 480,
          height: 679,
        },
      },
    }) as const;

  it('ファイルの情報を返す。PDF は読む前は pending、読んだらページ数・テキスト・表紙の URL。画像は content が null', async () => {
    const s = setup();
    const alice = s.user('alice').token(['notes:read', 'notes:write']);
    const doc = (await (await s.upload(alice, pdf('資料.pdf'))).json()) as {
      id: string;
      url: string;
    };
    const image = (await (await s.upload(alice, png())).json()) as { id: string };

    const get = async (id: string) =>
      (await s.app.request(`/api/v1/attachments/${id}`, { headers: alice })).json();
    expect(await get(doc.id)).toEqual({
      id: doc.id,
      filename: '資料.pdf',
      contentType: 'application/pdf',
      size: 64,
      url: doc.url,
      dimensions: null,
      content: { status: 'pending' },
      preview: null,
    });
    expect(await get(image.id)).toMatchObject({
      contentType: 'image/png',
      content: null,
      preview: null,
    });

    await s.attachments.saveContent(doc.id, read(doc.id), now);
    expect(await get(doc.id)).toMatchObject({
      content: {
        status: 'read',
        hasText: true,
        truncated: false,
        pdf: {
          pageCount: 2,
          coverUrl: `${doc.url}?variant=cover`,
          coverWidth: 480,
          coverHeight: 679,
        },
      },
    });
    await s.attachments.saveContent(doc.id, { status: 'unreadable' }, now);
    expect(await get(doc.id)).toMatchObject({ content: { status: 'unreadable' } });
  });

  it('/text は、取り出した文字を offset から limit 文字まで返し、続きの位置を知らせる。/attachments/{id} は文字を返さない', async () => {
    const s = setup();
    const alice = s.user('alice').token(['notes:read', 'notes:write']);
    const file = new File(['id,name'], '一覧.csv', { type: 'text/csv' });
    const doc = (await (await s.upload(alice, file)).json()) as { id: string };
    const content = async (path = '/text') => {
      const res = await s.app.request(`/api/v1/attachments/${doc.id}${path}`, { headers: alice });
      return ((await res.json()) as { content: unknown }).content;
    };
    expect(await content()).toEqual({ status: 'pending' });
    const save = (text: string) =>
      s.attachments.saveContent(doc.id, { status: 'read', text, pdf: null }, now);

    await save('番号😀名前');
    const rest = { status: 'read', hasText: true, truncated: false, pdf: null };
    expect(await content('')).toEqual(rest);
    expect(await content()).toEqual({ ...rest, text: '番号😀名前', nextOffset: null });
    expect(await content('/text?limit=3')).toEqual({ ...rest, text: '番号😀', nextOffset: 3 });
    expect(await content('/text?offset=3&limit=2')).toEqual({
      ...rest,
      text: '名前',
      nextOffset: null,
    });

    await save('a'.repeat(DEFAULT_ATTACHMENT_TEXT_LIMIT + 1));
    expect(await content()).toMatchObject({ nextOffset: DEFAULT_ATTACHMENT_TEXT_LIMIT });
    await save('a'.repeat(CONTENT_TEXT_MAX));
    expect(await content('')).toMatchObject({ status: 'read', truncated: true });

    await s.attachments.saveContent(doc.id, { status: 'unreadable' }, now);
    expect(await content()).toEqual({ status: 'unreadable' });
    const tooMany = await s.app.request(`/api/v1/attachments/${doc.id}/text?limit=100001`, {
      headers: alice,
    });
    expect(tooMany.status).toBe(400);
  });

  it('読める人は /files と同じ。ほかの人・ない ID は 404 ATTACHMENT_NOT_FOUND、トークンなしは 401', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const { id } = (await (await s.upload(alice, pdf())).json()) as { id: string };
    const bob = s.user('bob').token(['notes:read']);
    await expectProblem(
      await s.app.request(`/api/v1/attachments/${id}/text`, { headers: bob }),
      404,
      'ATTACHMENT_NOT_FOUND',
    );
    expect((await s.app.request(`/api/v1/attachments/${id}/text`)).status).toBe(401);
    await expectProblem(
      await s.app.request(`/api/v1/attachments/${id}`, { headers: bob }),
      404,
      'ATTACHMENT_NOT_FOUND',
    );
    await expectProblem(
      await s.app.request(`/api/v1/attachments/${crypto.randomUUID()}`, { headers: alice }),
      404,
      'ATTACHMENT_NOT_FOUND',
    );
    expect((await s.app.request(`/api/v1/attachments/${id}`)).status).toBe(401);
  });
});

describe('GET /files/{id}/{ファイル名}', () => {
  it('?variant=cover は、読み終えた PDF の表紙を WebP で本文の中に出す。読む前・画像・知らない variant は 404', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const doc = (await (await s.upload(alice, pdf('資料.pdf'))).json()) as {
      id: string;
      url: string;
    };
    const imageUrl = await s.uploaded(alice, png());
    const cover = (url: string) => s.app.request(`${url}?variant=cover`, { headers: alice });

    expect((await cover(doc.url)).status).toBe(404);
    const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46]);
    await s.storage.put(`attachments/${doc.id}/cover.webp`, webp, 'image/webp');
    await s.attachments.saveContent(
      doc.id,
      {
        status: 'read',
        text: '',
        pdf: {
          pageCount: 1,
          cover: {
            storageKey: `attachments/${doc.id}/cover.webp`,
            contentType: 'image/webp',
            width: 480,
            height: 679,
          },
        },
      },
      now,
    );
    const res = await cover(doc.url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('content-disposition')).toBe(
      `inline; filename*=UTF-8''${encodeURIComponent('資料')}.pdf.webp`,
    );
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(webp);
    expect((await cover(imageUrl)).status).toBe(404);
    expect((await s.app.request(`${doc.url}?variant=thumb`, { headers: alice })).status).toBe(404);
  });

  it('Word と PowerPoint は、変換し終えると、情報に PDF と表紙の URL を添え、?variant=pdf と cover で返す。変換する前は 404', async () => {
    const s = setup();
    const user = s.user('alice');
    const alice = user.token();
    const id = crypto.randomUUID();
    const storageKey = `attachments/${id}`;
    await s.attachments.storageCleanups.reserve(storageKey, now);
    await s.attachments.create({
      id,
      uploaderId: user.id,
      storageKey,
      filename: '資料.pptx',
      contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      size: 1,
      sha256: '',
      imageSize: null,
      createdAt: now,
    });
    const url = `/files/${id}/${encodeURIComponent('資料')}.pptx`;
    const get = async () =>
      (await s.app.request(`/api/v1/attachments/${id}`, { headers: alice })).json();
    const file = (variant: string) =>
      s.app.request(`${url}?variant=${variant}`, { headers: alice });
    expect(await get()).toMatchObject({
      content: { status: 'pending' },
      preview: { status: 'pending' },
    });
    expect((await file('pdf')).status).toBe(404);
    expect((await file('cover')).status).toBe(404);

    const contents = {
      'preview.pdf': ascii('%PDF-1.7 converted'),
      'cover.webp': Uint8Array.from([0x52, 0x49, 0x46, 0x46]),
    };
    for (const [key, bytes] of Object.entries(contents)) {
      await s.attachments.storageCleanups.reserve(key, now);
      await s.storage.put(key, Uint8Array.from(bytes), 'application/octet-stream');
    }
    const cover = {
      storageKey: 'cover.webp',
      contentType: 'image/webp',
      width: 480,
      height: 270,
    } as const;
    await s.attachments.savePreview(
      id,
      { status: 'ready', pdfStorageKey: 'preview.pdf', pageCount: 3, cover },
      now,
    );
    expect(await get()).toMatchObject({
      url,
      content: { status: 'pending' },
      preview: {
        status: 'ready',
        pdfUrl: `${url}?variant=pdf`,
        pageCount: 3,
        coverUrl: `${url}?variant=cover`,
        coverWidth: 480,
        coverHeight: 270,
      },
    });
    const converted = await file('pdf');
    expect(converted.headers.get('content-type')).toBe('application/pdf');
    expect(converted.headers.get('content-disposition')).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent('資料')}.pptx.pdf`,
    );
    expect(new Uint8Array(await converted.arrayBuffer())).toEqual(
      Uint8Array.from(contents['preview.pdf']),
    );
    expect((await file('cover')).headers.get('content-type')).toBe('image/webp');
    // 読めない人には、変換したものも返さない
    const bob = s.user('bob').token();
    for (const variant of ['pdf', 'cover']) {
      const res = await s.app.request(`${url}?variant=${variant}`, { headers: bob });
      expect(res.status).toBe(404);
    }
  });

  it('アップロードした人は、どのノートも使っていなくても読める。記録した種類で返し、ファイル名を示し、中身を推測させず、ブラウザーには置かせるが、使うたびに確かめさせる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const url = await s.uploaded(alice, png('スクリーンショット 1.png', 100));

    const res = await s.app.request(url, { headers: alice });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-disposition')).toBe(
      `inline; filename*=UTF-8''${encodeURIComponent('スクリーンショット')}%201.png`,
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pngBytes(100));
  });

  it('?variant=small は、小さくした写真を返し、まだなければ本体を返す。読める人は本体と同じ', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const original = pngBytes(100);
    new DataView(original.buffer).setUint32(16, 4000);
    new DataView(original.buffer).setUint32(20, 3000);
    const url = await s.uploaded(alice, new File([original], '配線.png', { type: 'image/png' }));
    const note = await s.createNote(alice, { markdown: `![](${url})` });
    await s.publish(alice, note, 0);
    const small = (headers: Record<string, string>, etag = '') =>
      s.app.request(`${url}?variant=small`, { headers: { ...headers, 'if-none-match': etag } });
    const bytesOf = async (res: Response) => new Uint8Array(await res.arrayBuffer());

    const before = await small(bob);
    expect(before.headers.get('content-type')).toBe('image/png');
    const kept = before.headers.get('etag') ?? '';
    expect(await bytesOf(before)).toEqual(original);
    expect((await small(bob, kept)).status).toBe(304);

    const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46]);
    await s.attachments.storageCleanups.reserve('small.webp', now);
    await s.storage.put('small.webp', webp, 'image/webp');
    await s.attachments.saveSmallImage(
      url.split('/')[2] ?? '',
      { storageKey: 'small.webp', contentType: 'image/webp', width: 1600, height: 1200 },
      now,
    );
    // 本体を持っていたブラウザーにも、小さくした写真を送り直す
    const after = await small(bob, kept);
    expect(after.status).toBe(200);
    expect(after.headers.get('content-type')).toBe('image/webp');
    expect(after.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(await bytesOf(after)).toEqual(webp);
    const etag = after.headers.get('etag') ?? '';
    expect((await small(bob, etag)).status).toBe(304);
    // 拡大で読む本体は変わらない
    expect(await bytesOf(await s.app.request(url, { headers: bob }))).toEqual(original);

    const visibility = { visibility: 'private', publishedRevision: 1 };
    expect((await s.send('PUT', `/notes/${note}/visibility`, alice, visibility)).status).toBe(200);
    await expectProblem(await small(bob), 404, 'NOT_FOUND');
    await expectProblem(await small(bob, etag), 404, 'NOT_FOUND');
    expect((await small(alice)).status).toBe(200);
  });

  it('ブラウザーが持っていれば 304 で本体を送らず、読めなくなったら、持っていてもすぐ 404 にする', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const url = await s.uploaded(alice, png('図.png', 100));
    const note = await s.createNote(alice, { markdown: `![](${url})` });
    await s.publish(alice, note, 0);
    const etag = (await s.app.request(url, { headers: bob })).headers.get('etag') ?? '';
    const again = (headers: Record<string, string> = bob, tag = etag, path = url) =>
      s.app.request(path, { headers: { ...headers, 'if-none-match': tag } });

    const kept = await again();
    expect(kept.status).toBe(304);
    expect(kept.headers.get('cache-control')).toBe('private, no-cache');
    expect((await again(bob, '"other"')).status).toBe(200);
    // 作っていない表紙を、本体の印で「変わっていない」にしない
    expect((await again(bob, etag, `${url}?variant=cover`)).status).toBe(404);

    const visibility = { visibility: 'private', publishedRevision: 1 };
    expect((await s.send('PUT', `/notes/${note}/visibility`, alice, visibility)).status).toBe(200);
    await expectProblem(await again(), 404, 'NOT_FOUND');
    await expectProblem(await again({}), 404, 'NOT_FOUND');
    expect((await again(alice)).status).toBe(304);
  });

  it('画像でないファイルは、本文の中に開かずダウンロードさせる（attachment）', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const url = await s.uploaded(alice, pdf('資料.pdf'));

    const res = await s.app.request(url, { headers: alice });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent('資料')}.pdf`,
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('図（編集用のデータの入った SVG）は画像の種類で返すが、スクリプトを含みうるので、開くとダウンロードさせる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" content="&lt;mxfile&gt;&lt;/mxfile&gt;"/>';
    const uploaded = await s.upload(alice, new File([svg], '図.drawio.svg'));
    const { url, contentType } = (await uploaded.json()) as { url: string; contentType: string };
    expect(contentType).toBe('image/svg+xml');

    const res = await s.app.request(url, { headers: alice });
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent('図')}.drawio.svg`,
    );
    expect(await res.text()).toBe(svg);
  });

  it("ファイル名の ' ( ) * も、ヘッダーの filename* の決まり（RFC 8187）どおりに符号にする", async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const url = await s.uploaded(alice, png("it's (1)*.png"));
    expect((await s.app.request(url, { headers: alice })).headers.get('content-disposition')).toBe(
      "inline; filename*=UTF-8''it%27s%20%281%29%2A.png",
    );
  });

  describe('動画', () => {
    const setupVideo = async (data?: string) => {
      const s = setup();
      const alice = s.user('alice').token(['notes:read', 'notes:write']);
      const file = mp4(data);
      const url = await s.uploaded(alice, file);
      const read = (range?: string, headers: Record<string, string> = alice) =>
        s.app.request(url, { headers: { ...headers, ...(range ? { range } : {}) } });
      return { ...s, alice, url, size: file.size, read };
    };

    it('撮った場所を除いて保存し、縦横を情報に添える', async () => {
      const s = await setupVideo();
      const body = await (await s.read()).text();
      expect(body).toContain('0123456789');
      expect(body).not.toContain('+35.1');
      const id = s.url.split('/')[2];
      const res = await s.app.request(`/api/v1/attachments/${id}`, { headers: s.alice });
      expect(await res.json()).toMatchObject({
        contentType: 'video/mp4',
        size: s.size,
        dimensions: { width: 640, height: 360 },
      });
    });

    it('Range で求めた一部だけを 206 で返す。全体の応答では、一部を求められることを示す', async () => {
      const s = await setupVideo();
      const { size } = s;
      const whole = await s.read();
      expect(whole.status).toBe(200);
      expect(whole.headers.get('accept-ranges')).toBe('bytes');

      const data = size - 10;
      for (const [range, start, end, text] of [
        [`bytes=${data + 2}-${data + 4}`, data + 2, data + 4, '234'],
        [`bytes=${data + 7}-`, data + 7, size - 1, '789'],
        [`bytes=${data + 8}-${size + 100}`, data + 8, size - 1, '89'],
        ['bytes=-3', size - 3, size - 1, '789'],
      ] as const) {
        const res = await s.read(range);
        expect(res.status, range).toBe(206);
        expect(res.headers.get('content-range')).toBe(`bytes ${start}-${end}/${size}`);
        expect(res.headers.get('content-type')).toBe('video/mp4');
        expect(res.headers.get('cache-control')).toBe('private, no-cache');
        expect(await res.text()).toBe(text);
      }
    });

    it(`終わりを指定しない要求には、${OPEN_RANGE_MAX} バイトまでを返す。続きは次の要求で読める`, async () => {
      const s = await setupVideo('x'.repeat(OPEN_RANGE_MAX + 10));
      const first = await s.read('bytes=0-');
      expect(first.headers.get('content-range')).toBe(`bytes 0-${OPEN_RANGE_MAX - 1}/${s.size}`);
      const rest = await s.read(`bytes=${OPEN_RANGE_MAX}-`);
      expect((await rest.arrayBuffer()).byteLength).toBe(s.size - OPEN_RANGE_MAX);
    });

    it('ファイルの外なら 416。読めない書き方・いくつもの部分・条件の付いた要求には全体を返す', async () => {
      const s = await setupVideo();
      for (const range of [`bytes=${s.size}-`, 'bytes=-0']) {
        const res = await s.read(range);
        expect(res.status, range).toBe(416);
        expect(res.headers.get('content-range')).toBe(`bytes */${s.size}`);
      }
      for (const range of ['bytes=5-2', 'bytes=0-1,3-4', 'bytes=-', 'items=0-1']) {
        expect(await statusOf(await s.read(range)), range).toBe(200);
      }
      const ifRange = async (tag: string) =>
        statusOf(await s.read('bytes=0-1', { ...s.alice, 'if-range': tag }));
      expect(await ifRange('"1"')).toBe(200);
      expect(await ifRange((await s.read('bytes=0-1')).headers.get('etag') ?? '')).toBe(206);
    });

    it('一部だけを読むのも、読める人は全体と同じ。読めない人・ログインしていない人には 404', async () => {
      const s = await setupVideo();
      const bob = s.user('bob').token(['notes:read']);
      expect((await s.read('bytes=0-1', bob)).status).toBe(404);
      expect((await s.read('bytes=0-1', {})).status).toBe(404);
      const note = await s.createNote(s.alice, { title: '動画', markdown: `![操作](${s.url})` });
      await s.publish(s.alice, note, 0);
      expect((await s.read('bytes=0-1', bob)).status).toBe(206);
    });

    it('動画でないファイルは、Range があっても全体を返す', async () => {
      const s = setup();
      const alice = s.user('alice').token();
      const url = await s.uploaded(alice, pdf());
      const res = await s.app.request(url, { headers: { ...alice, range: 'bytes=0-1' } });
      expect(res.status).toBe(200);
      expect(res.headers.get('accept-ranges')).toBeNull();
    });
  });

  it('ほかの人は、そのファイルを使うノートが自分に並ぶとき（公開した公開ノート）だけ読める', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = await s.user('bob').session();
    const url = await s.uploaded(alice);
    await expectProblem(await s.app.request(url, { headers: bob }), 404, 'NOT_FOUND');

    const id = await s.createNote(alice, { title: '手順', markdown: `![図](${url})` });
    // まだ公開していないノートは、書いた人にしか並ばない
    await expectProblem(await s.app.request(url, { headers: bob }), 404, 'NOT_FOUND');

    await s.publish(alice, id, 0);
    expect((await s.app.request(url, { headers: bob })).status).toBe(200);

    expect(
      (
        await s.send('PUT', `/notes/${id}/visibility`, alice, {
          visibility: 'private',
          publishedRevision: 1,
        })
      ).status,
    ).toBe(200);
    await expectProblem(await s.app.request(url, { headers: bob }), 404, 'NOT_FOUND');
  });

  it('未使用の記録後、削除直前に保存した下書きの添付は読める', async () => {
    const s = setup();
    const alice = s.user('alice').token(['notes:read', 'notes:write']);
    const url = await s.uploaded(alice);
    expect(await s.clean()).toBe(0);
    s.setNow(new Date(now.getTime() + 86_400_000));
    const remove = s.attachments.deleteUnused.bind(s.attachments);
    s.attachments.deleteUnused = async (...args) => {
      await s.createNote(alice, { title: '手順', markdown: `![図](${url})` });
      return remove(...args);
    };
    expect(await s.clean()).toBe(0);
    expect((await s.app.request(url, { headers: alice })).status).toBe(200);
  });

  it('ゴミ箱の添付は整理しても残り、戻すと元の読者が読める。完全削除後は未使用になってから24時間で消える', async () => {
    const s = setup();
    const owner = s.user('alice');
    const alice = owner.token(['notes:read', 'notes:write']);
    const bob = s.user('bob').token(['notes:read']);
    const carol = s.user('carol').token(['notes:read']);
    const url = await s.uploaded(alice);
    const id = await s.createNote(alice, { title: '手順', markdown: `![図](${url})` });
    await s.publish(alice, id, 0);
    const path = `/notes/${id}`;
    expect(
      (
        await s.send('PUT', `${path}/visibility`, alice, {
          visibility: 'restricted',
          publishedRevision: 1,
        })
      ).status,
    ).toBe(200);
    expect(
      (await s.send('PUT', `${path}/readers/bob`, alice, { publishedRevision: 1 })).status,
    ).toBe(200);
    const statuses = (headers: Record<string, string>) =>
      Promise.all(
        [`/api/v1${path}`, url, `/api/v1/attachments/${url.split('/')[2]}`].map(
          async (target) => (await s.app.request(target, { headers })).status,
        ),
      );
    const visible = [200, 200, 200];
    const hidden = [404, 404, 404];
    expect(await statuses(bob)).toEqual(visible);
    expect(await statuses(carol)).toEqual(hidden);
    const trash = () => trashDraft(s.app, id, alice);
    expect((await trash()).status).toBe(204);
    expect(await statuses(bob)).toEqual(hidden);
    expect(await statuses(carol)).toEqual(hidden);
    const day = 86_400_000;
    const later = (days: number) => new Date(now.getTime() + days * day);
    expect(await s.clean()).toBe(0);
    s.setNow(later(1));
    expect(await s.clean()).toBe(0);
    expect((await s.send('POST', `${path}/restore`, alice, { trashGeneration: 1 })).status).toBe(
      200,
    );
    expect(await statuses(bob)).toEqual(visible);
    expect(await statuses(carol)).toEqual(hidden);
    expect((await trash()).status).toBe(204);
    expect(
      (
        await s.app.request(`/api/v1/trash/${id}`, {
          method: 'DELETE',
          headers: { 'If-Match': '2', ...(await owner.session()), 'sec-fetch-site': 'same-origin' },
        })
      ).status,
    ).toBe(204);
    expect(await s.clean()).toBe(0);
    s.setNow(new Date(later(2).getTime() - 1));
    expect(await s.clean()).toBe(0);
    s.setNow(later(2));
    expect(await s.clean()).toBe(1);
  });

  it('コメントに貼ったファイルは、上げた人の削除していないコメントが使い、そのノートを読める人なら読める。ほかの人のコメントに ID を書いても読めない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const carol = await s.user('carol').session();
    const id = await s.createNote(alice, { title: '手順', markdown: '本文' });
    await s.publish(alice, id, 0);
    const url = await s.uploaded(bob);
    const comment = async (headers: Record<string, string>, body: string) => {
      const res = await s.send('POST', `/notes/${id}/comments`, headers, { body });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    };

    // 上げていない人のコメントに書いた ID では読めない
    await comment(alice, `![図](${url})`);
    await expectProblem(await s.app.request(url, { headers: carol }), 404, 'NOT_FOUND');

    const own = await comment(bob, `![図](${url})`);
    expect((await s.app.request(url, { headers: carol })).status).toBe(200);
    expect(
      (await s.app.request(`/api/v1/attachments/${url.split('/')[2]}`, { headers: carol })).status,
    ).toBe(200);

    // ノートを読めなくなると読めない
    expect(
      (
        await s.send('PUT', `/notes/${id}/visibility`, alice, {
          visibility: 'private',
          publishedRevision: 1,
        })
      ).status,
    ).toBe(200);
    await expectProblem(await s.app.request(url, { headers: carol }), 404, 'NOT_FOUND');
    expect(
      (
        await s.send('PUT', `/notes/${id}/visibility`, alice, {
          visibility: 'public',
          publishedRevision: 1,
        })
      ).status,
    ).toBe(200);
    expect((await s.app.request(url, { headers: carol })).status).toBe(200);

    // コメントから外すか、コメントを消すと読めない
    expect(
      (await s.send('PATCH', `/comments/${own}`, bob, { baseVersion: 0, body: '外した' })).status,
    ).toBe(200);
    await expectProblem(await s.app.request(url, { headers: carol }), 404, 'NOT_FOUND');
    expect(
      (await s.send('PATCH', `/comments/${own}`, bob, { baseVersion: 1, body: `[資料](${url})` }))
        .status,
    ).toBe(200);
    expect((await s.app.request(url, { headers: carol })).status).toBe(200);
    const removed = await s.app.request(`/api/v1/comments/${own}`, {
      method: 'DELETE',
      headers: { ...bob, 'if-match': '"2"' },
    });
    expect(removed.status).toBe(204);
    await expectProblem(await s.app.request(url, { headers: carol }), 404, 'NOT_FOUND');
  });

  it('公開したノートの下書きにだけ書いた PDF は、公開し直すまでほかの人には本体・表紙・情報のどれも 404。公開すると読め、次の下書きから外しても公開し直すまでは読める', async () => {
    const s = setup();
    const alice = s.user('alice').token(['notes:read', 'notes:write']);
    const bob = s.user('bob').token(['notes:read']);
    const doc = (await (await s.upload(alice, pdf('検討資料.pdf'))).json()) as {
      id: string;
      url: string;
    };
    const cover = `attachments/${doc.id}/cover.webp`;
    await s.storage.put(cover, Uint8Array.from([0x52, 0x49, 0x46, 0x46]), 'image/webp');
    await s.attachments.saveContent(
      doc.id,
      {
        status: 'read',
        text: '',
        pdf: {
          pageCount: 1,
          cover: { storageKey: cover, contentType: 'image/webp', width: 480, height: 679 },
        },
      },
      now,
    );
    /** 本体・表紙・情報の応答の状態 */
    const statuses = async (headers: Record<string, string>) =>
      Promise.all(
        [doc.url, `${doc.url}?variant=cover`, `/api/v1/attachments/${doc.id}`].map(async (path) =>
          statusOf(await s.app.request(path, { headers })),
        ),
      );
    const id = await s.createNote(alice, { title: '装置の操作手順', markdown: '手順' });
    await s.publish(alice, id, 0);
    const draft = async (version: number, markdown: string) => {
      const res = await s.app.request(`/api/v1/notes/${id}`, {
        method: 'PATCH',
        headers: { ...alice, 'content-type': 'application/json', 'if-match': `${version}` },
        body: JSON.stringify({ markdown }),
      });
      expect(res.status).toBe(200);
    };

    await draft(0, `手順\n\n[検討資料.pdf](${doc.url})`);
    expect(await statuses(alice)).toEqual([200, 200, 200]);
    expect(await statuses(bob)).toEqual([404, 404, 404]);

    await s.publish(alice, id, 1);
    expect(await statuses(bob)).toEqual([200, 200, 200]);

    await draft(1, '手順');
    expect(await statuses(bob)).toEqual([200, 200, 200]);
    await s.publish(alice, id, 2);
    expect(await statuses(bob)).toEqual([404, 404, 404]);
  });

  it('ログインしていないか、読み取りのスコープのないトークンでは、ないときと同じく 404。読み取りだけのトークンで読める', async () => {
    const s = setup();
    const alice = s.user('alice');
    const url = await s.uploaded(alice.token());

    await expectProblem(await s.app.request(url), 404, 'NOT_FOUND');
    await expectProblem(await s.app.request(url, { headers: alice.token([]) }), 404, 'NOT_FOUND');
    expect((await s.app.request(url, { headers: alice.token(['notes:read']) })).status).toBe(200);
    expect((await s.app.request(url, { headers: await alice.session() })).status).toBe(200);
  });

  it('ID の形でないか、ない ID は 404', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    for (const path of ['/files/not-a-uuid/a.png', `/files/${crypto.randomUUID()}/a.png`]) {
      await expectProblem(await s.app.request(path, { headers: alice }), 404, 'NOT_FOUND');
    }
  });
});

describe('GET /html/{id}（投稿された HTML の表示）', () => {
  const source = '<!doctype html><title>報告</title><p>本文</p>';
  const html = (content: BlobPart = source) => new File([content], '報告.html');
  /** 枠（iframe）の中で開くときに、ブラウザーが付けるヘッダー */
  const framed = { 'sec-fetch-dest': 'iframe' };
  const posted = async (file = html(), deps: Parameters<typeof setup>[0] = {}) => {
    const s = setup(deps);
    const alice = s.user('alice').token();
    const { id, url } = (await (await s.upload(alice, file)).json()) as { id: string; url: string };
    return { ...s, alice, id, url };
  };

  it('枠の中では、HTML の全文に外部へのリンクを新しいタブで開くスクリプトだけを足し、このサービスのオリジンを持たせずに返す', async () => {
    const s = await posted();
    const res = await s.app.request(`/html/${s.id}`, {
      headers: { ...s.alice, ...framed },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    // 外から読み込めるのは、決めた CDN のスクリプト・スタイル・フォントだけ。ホストを絞らない書き方（https: や *）を許さない
    const cdn = [
      'https://cdn.jsdelivr.net',
      'https://cdnjs.cloudflare.com',
      'https://unpkg.com',
      'https://esm.sh',
      'https://cdn.tailwindcss.com',
      'https://cdn.plot.ly',
      'https://d3js.org',
      'https://code.jquery.com',
      'https://fonts.googleapis.com',
      'https://fonts.gstatic.com',
    ].join(' ');
    // 通信（connect-src）と中の枠（frame-src）は default-src で止める
    expect(res.headers.get('content-security-policy')?.split('; ').toSorted()).toEqual(
      [
        'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
        "default-src 'none'",
        `script-src 'unsafe-inline' 'unsafe-eval' blob: data: ${cdn}`,
        `style-src 'unsafe-inline' data: ${cdn}`,
        `font-src data: ${cdn}`,
        'img-src data: blob:',
        'media-src data: blob:',
        'worker-src blob:',
        "form-action 'none'",
        "base-uri 'none'",
        "frame-ancestors 'self'",
      ].toSorted(),
    );
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const body = await res.text();
    expect(body.startsWith(source)).toBe(true);
    expect(body.slice(source.length).trim()).toMatch(/^<script>[^<]*<\/script>$/);
  });

  it('スクリプトを止める設定なら、外から何も読み込ませず、新しいタブも開かせない。スクリプトがあれば、止めていることを足す', async () => {
    const view = async (source: string) => {
      const s = await posted(html(source), { staticHtml: true });
      const res = await s.app.request(`/html/${s.id}`, { headers: { ...s.alice, ...framed } });
      return {
        policy: res.headers.get('content-security-policy'),
        dnsPrefetch: res.headers.get('x-dns-prefetch-control'),
        body: await res.text(),
      };
    };
    const plain = await view(source);
    expect(plain.body).toBe(source);
    expect(plain.dnsPrefetch).toBe('off');
    expect(plain.policy?.split('; ').toSorted()).toEqual(
      [
        'sandbox',
        "default-src 'none'",
        "style-src 'unsafe-inline' data:",
        'font-src data:',
        'img-src data: blob:',
        'media-src data: blob:',
        "form-action 'none'",
        "base-uri 'none'",
        "frame-ancestors 'self'",
      ].toSorted(),
    );
    const chart = `${source}<SCRIPT src="https://cdn.plot.ly/plotly.js"></SCRIPT>`;
    const { body } = await view(chart);
    expect(body.startsWith(chart)).toBe(true);
    // どの文字コードの HTML に足しても読める
    expect(body.slice(chart.length)).toMatch(/^[\0-\x7f]+$/);
    expect(body.slice(chart.length)).toContain('Scripts in this HTML are turned off');
  });

  it('アドレス欄から開くか、枠の中かどうかが分からなければ、表示せずに画面のビューアへ移す', async () => {
    const s = await posted();
    for (const headers of [{ ...s.alice, 'sec-fetch-dest': 'document' }, s.alice]) {
      const res = await s.app.request(`/html/${s.id}`, { headers });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(`/attachments/${s.id}`);
    }
  });

  it('UTF-8 でない HTML には文字コードを示さない（HTML の meta に任せる）', async () => {
    const s = await posted(html(Uint8Array.from([...ascii('<!doctype html><p>'), 0x82, 0xa0])));
    const res = await s.app.request(`/html/${s.id}`, { headers: { ...s.alice, ...framed } });
    expect(res.headers.get('content-type')).toBe('text/html');
  });

  it('読める人は /files と同じ。読めない人・ログインしていない人・HTML でないファイルは 404', async () => {
    const s = await posted();
    const bob = s.user('bob').token(['notes:read']);
    const open = async (headers = {}, id = s.id) =>
      s.app.request(`/html/${id}`, { headers: { ...headers, ...framed } });
    await expectProblem(await open(bob), 404, 'NOT_FOUND');
    await expectProblem(await open(), 404, 'NOT_FOUND');
    const image = (await (await s.upload(s.alice, png())).json()) as { id: string };
    await expectProblem(await open(s.alice, image.id), 404, 'NOT_FOUND');
    const note = await s.createNote(s.alice, { markdown: `[報告](${s.url})` });
    await s.publish(s.alice, note, 0);
    expect((await open(bob)).status).toBe(200);
  });

  it('/files は HTML もダウンロードさせ、開いても何も動かさない', async () => {
    const s = await posted();
    const res = await s.app.request(s.url, { headers: s.alice });
    expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await res.text()).toBe(source);
  });
});

describe('PUT・DELETE /me/avatar と GET /avatars/{ユーザーID}', () => {
  /** multipart/form-data の file にファイルを入れて PUT /me/avatar に送る */
  const putAvatar = (s: ReturnType<typeof setup>, headers: Record<string, string>, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return s.app.request('/api/v1/me/avatar', {
      method: 'PUT',
      headers: { 'if-match': '"none"', ...headers },
      body: form,
    });
  };

  it('アイコンはログインした人ならだれでも読める。置換後は古い確認では消せず、再確認して消すと 404 に戻る', async () => {
    const s = setup();
    const alice = s.user('alice');
    const aliceSession = await alice.session();
    const bob = s.user('bob').token(['notes:read']);
    const avatar = () => s.app.request(`/avatars/${alice.id}`, { headers: bob });

    expect((await avatar()).status).toBe(404);
    expect((await putAvatar(s, aliceSession, png('顔.png'))).status).toBe(204);
    const res = await avatar();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pngBytes());
    // 持っている画像と同じなら 304、替えたら新しい画像を返す
    const etag = res.headers.get('etag') ?? '';
    const again = () =>
      s.app.request(`/avatars/${alice.id}`, { headers: { ...bob, 'if-none-match': etag } });
    expect((await again()).status).toBe(304);
    expect((await putAvatar(s, aliceSession, png())).status).toBe(409);
    expect((await putAvatar(s, { ...aliceSession, 'if-match': '*' }, png())).status).toBe(400);
    expect((await putAvatar(s, { ...aliceSession, 'if-match': etag }, png('顔.png'))).status).toBe(
      204,
    );
    const replaced = await again();
    expect(replaced.status).toBe(200);
    expect(replaced.headers.get('etag')).not.toBe(etag);

    expect((await putAvatar(s, { ...aliceSession, 'if-match': etag }, png())).status).toBe(409);
    expect(
      (
        await s.app.request('/api/v1/me/avatar', {
          method: 'DELETE',
          headers: { ...aliceSession, 'if-match': etag },
        })
      ).status,
    ).toBe(409);
    expect((await avatar()).headers.get('etag')).toBe(replaced.headers.get('etag'));
    const removed = await s.app.request('/api/v1/me/avatar', {
      method: 'DELETE',
      headers: { ...aliceSession, 'if-match': replaced.headers.get('etag') ?? '' },
    });
    expect(removed.status).toBe(204);
    const gone = await avatar();
    expect(gone.status).toBe(404);
    expect(gone.headers.get('cache-control')).toBe('private, no-cache');
  });

  it('前の画像を消せなくても、替える・外すは成功し、新しい状態が見える', async () => {
    const s = setup();
    const alice = s.user('alice');
    const session = await alice.session();
    const avatar = () => s.app.request(`/avatars/${alice.id}`, { headers: session });
    expect((await putAvatar(s, session, png('前.png', 64))).status).toBe(204);
    s.storage.delete = async () => {
      throw new Error('ストレージが止まっている');
    };

    expect(
      (
        await putAvatar(
          s,
          { ...session, 'if-match': (await avatar()).headers.get('etag') ?? '' },
          png('新.png', 128),
        )
      ).status,
    ).toBe(204);
    expect(new Uint8Array(await (await avatar()).arrayBuffer())).toEqual(pngBytes(128));
    const removed = await s.app.request('/api/v1/me/avatar', {
      method: 'DELETE',
      headers: { ...session, 'if-match': (await avatar()).headers.get('etag') ?? '' },
    });
    expect(removed.status).toBe(204);
    expect((await avatar()).status).toBe(404);
  });

  it('画像でなければ 415、上限を超えれば 413、トークンからは 403', async () => {
    const s = setup();
    const alice = s.user('alice');
    const session = await alice.session();
    expect((await putAvatar(s, session, pdf())).status).toBe(415);
    expect((await putAvatar(s, session, png('大.png', AVATAR_MAX_BYTES + 1))).status).toBe(413);
    expect((await putAvatar(s, alice.token(), png())).status).toBe(403);
    expect((await s.app.request(`/avatars/${alice.id}`, { headers: session })).status).toBe(404);
  });

  it('認証できなければ、上げてあっても 404', async () => {
    const s = setup();
    const alice = s.user('alice');
    expect((await putAvatar(s, await alice.session(), png())).status).toBe(204);
    expect((await s.app.request(`/avatars/${alice.id}`)).status).toBe(404);
  });
});

describe('外のサイトのリンクのカード', () => {
  const url = 'https://a.example.com/?a=1&b=2';
  const imageId = '0190c3a2-1111-7000-8000-00000000000c';
  const image = `/link-cards/${imageId}`;
  /** alice のノート。リンク先のページは読み終えている */
  const withCard = async (visibility: 'public' | 'private' = 'public') => {
    const s = setup();
    const alice = await s.user('alice').session();
    const bob = s.user('bob');
    const id = await s.createNote(alice, { title: '参考', markdown: url, visibility });
    await s.publish(alice, id, 0);
    await s.linkCards.storageCleanups.reserve(`link-cards/${imageId}`, new Date(now.getTime() + 1));
    await s.linkCards.replaceNote(id, [url], { now, staleBefore: now });
    await s.linkCards.recordRead(
      url,
      {
        title: '題',
        description: '説明',
        image: { id: imageId, contentType: 'image/png', width: 1200, height: 630 },
      },
      { listedAt: now, retry: null },
    );
    await s.storage.put(`link-cards/${imageId}`, pngBytes(64), 'image/png');
    const cards = (headers: Record<string, string>) =>
      s.app.request(`/api/v1/notes/${id}/link-cards`, { headers });
    return { ...s, alice, bob, id, cards };
  };

  it('読めるノートのカードを、画像の URL と大きさを付けて返す', async () => {
    const s = await withCard();
    const res = await s.cards(await s.bob.session());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      cards: [
        { url, title: '題', description: '説明', image: { url: image, width: 1200, height: 630 } },
      ],
    });
  });

  it('読めないノートは 404、トークンでは 403、ログインしていなければ 401', async () => {
    const s = await withCard('private');
    expect((await s.cards(s.alice)).status).toBe(200);
    await expectProblem(await s.cards(await s.bob.session()), 404, 'NOT_FOUND');
    await expectProblem(await s.cards(s.bob.token()), 403, 'FORBIDDEN');
    await expectProblem(await s.cards({}), 401, 'UNAUTHORIZED');
  });

  it('管理者が止めている間は、読んであるカードも返さない', async () => {
    const s = await withCard();
    await s.setSettings({ linkCards: false });
    expect(await (await s.cards(s.alice)).json()).toEqual({ cards: [] });
  });

  it('管理者が除いたサイトのカードは返さず、除くのをやめればまた返す', async () => {
    const s = await withCard();
    const shown = async () => (await (await s.cards(s.alice)).json()).cards.length;
    await s.setSettings({ linkCardExcludedHosts: [new URL(url).hostname] });
    expect(await shown()).toBe(0);
    await s.setSettings({ linkCardExcludedHosts: [] });
    expect(await shown()).toBe(1);
  });

  it('画像は、ログインした人にだけ、保存したときの形式で返す', async () => {
    const s = await withCard();
    const res = await s.app.request(image, { headers: s.alice });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pngBytes(64));
    for (const [path, headers] of [
      [image, {}],
      [image.replace(/c$/, 'd'), s.alice],
      ['/link-cards/a.png', s.alice],
    ] as const) {
      await expectProblem(await s.app.request(path, { headers }), 404, 'NOT_FOUND');
    }
  });
});
