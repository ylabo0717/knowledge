import { isDefinedError, ORPCError } from '@orpc/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { jaErrorText } from '../i18n/testing';
import { createApiClient } from './api';
import { requestFailure } from './request-failure';
import { isWriterReplaced, writerSignedIn } from './signed-in';

/** 更新が返す下書き */
const draft = {
  id: 'n1',
  title: '題',
  tags: [],
  emoji: null,
  aiGenerated: false,
  markdown: '本文',
  visibility: 'public',
  version: 4,
  trashScope: 'a'.repeat(64),
  publishedRevision: null,
  readers: [],
  coEditors: [],
  editing: null,
  hasUnpublishedChanges: true,
  hasUnpublishedAgentEdits: false,
  relationIds: [],
  relationsChanged: false,
  createdByType: 'human',
  lastEditedByType: 'human',
  acceptsComments: true,
  secrets: { findings: [], complete: true },
  updatedAt: '2026-11-27T10:05:00+09:00',
};

const problem = (body: object, status: number) =>
  new Response(JSON.stringify({ type: 'about:blank', status, ...body }), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  });

/** API の応答を差し替え、送られた要求を記録する */
function respond(response: () => Response) {
  const sent: Request[] = [];
  vi.stubGlobal('fetch', async (input: Request, init?: RequestInit) => {
    sent.push(new Request(input, init));
    return response();
  });
  return sent;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const api = createApiClient('http://api.test/api/v1');
const update = { params: { id: 'n1' }, headers: { 'if-match': '"3"' }, body: { markdown: 'x' } };

describe('createApiClient', () => {
  it.each(['86400', undefined, '1.5', '-1', '9e3', '999999999999999'])(
    '上限の応答の Retry-After が %s のとき、秒数が分かれば次の時刻を返す',
    async (seconds) => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T00:00:00Z') });
      try {
        respond(() => {
          const res = problem({ code: 'TOO_MANY_LOGIN_ATTEMPTS', title: '上限' }, 429);
          if (seconds) res.headers.set('Retry-After', seconds);
          return res;
        });
        await expect(api.auth.login({ code: '123456' })).rejects.toMatchObject({
          defined: true,
          code: 'TOO_MANY_LOGIN_ATTEMPTS',
          data: seconds === '86400' ? new Date('2026-12-28T00:00:00Z') : undefined,
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('更新は If-Match にバージョン番号を付けて PATCH で送り、下書きを返す', async () => {
    const sent = respond(() => Response.json(draft));

    await expect(
      api.notes.update({
        params: { id: 'n1' },
        headers: { 'if-match': '"3"' },
        body: { title: '題', markdown: '本文' },
      }),
    ).resolves.toEqual(draft);

    const [request] = sent;
    expect(request?.method).toBe('PATCH');
    expect(request?.url).toBe('http://api.test/api/v1/notes/n1');
    expect(request?.headers.get('if-match')).toBe('"3"');
    expect(await request?.json()).toEqual({ title: '題', markdown: '本文' });
  });

  it('画像のアップロードは multipart/form-data の file に入れて POST し、本文に貼る URL を受け取る', async () => {
    const attachment = {
      id: 'a1',
      filename: '図.png',
      contentType: 'image/png',
      size: 3,
      url: '/files/a1/%E5%9B%B3.png',
    };
    const sent = respond(() => Response.json(attachment, { status: 201 }));
    const file = new File([new Uint8Array([1, 2, 3])], '図.png', { type: 'image/png' });

    await expect(api.attachments.upload({ file })).resolves.toEqual(attachment);

    const [request] = sent;
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe('http://api.test/api/v1/attachments');
    expect(request?.headers.get('content-type')).toContain('multipart/form-data');
    const form = await request?.formData();
    const received = form?.get('file');
    expect(received).toBeInstanceOf(File);
    expect((received as File).name).toBe('図.png');
    expect(new Uint8Array(await (received as File).arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  it('ゴミ箱から戻すのは、CSRF の対策で断られないよう確認した世代を JSON で Content-Type 付きで POST する', async () => {
    const sent = respond(() => Response.json(draft));

    await expect(
      api.notes.restore({ params: { id: 'n1' }, body: { trashGeneration: 1 } }),
    ).resolves.toEqual(draft);

    const [request] = sent;
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe('http://api.test/api/v1/notes/n1/restore');
    expect(request?.headers.get('content-type')).toContain('application/json');
    expect(await request?.json()).toEqual({ trashGeneration: 1 });
  });

  it('閲覧の記録も、空の JSON を Content-Type 付きで POST し、本文のない 204 を受け取る', async () => {
    const sent = respond(() => new Response(null, { status: 204 }));

    await expect(api.notes.recordView({ params: { id: 'n1' }, body: {} })).resolves.toBeUndefined();

    const [request] = sent;
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe('http://api.test/api/v1/notes/n1/views');
    expect(request?.headers.get('content-type')).toContain('application/json');
    expect(await request?.json()).toEqual({});
  });

  it('409 の problem+json を、契約に定義した CONFLICT のエラーにして最新の内容を添える', async () => {
    respond(() =>
      problem(
        { title: '他の画面で更新されています', code: 'CONFLICT', data: { current: draft } },
        409,
      ),
    );

    const error = await api.notes.update(update).catch((e: unknown) => e);

    expect(isDefinedError(error)).toBe(true);
    expect(error).toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: '他の画面で更新されています',
      data: { current: { version: 4 } },
    });
  });

  it('ログインの失敗を、契約に定義した LOGIN_FAILED のエラーにする', async () => {
    respond(() => problem({ title: 'コードが違います', code: 'LOGIN_FAILED' }, 401));

    const error = await api.auth.login({ code: '123456' }).catch((e: unknown) => e);

    expect(isDefinedError(error)).toBe(true);
    expect(error).toMatchObject({
      code: 'LOGIN_FAILED',
      message: 'コードが違います',
    });
  });

  it('契約にないエラーも、title を説明にした oRPC のエラーにする', async () => {
    respond(() => problem({ title: '本文が大きすぎます', code: 'PAYLOAD_TOO_LARGE' }, 413));

    const error = await api.notes.update(update).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ORPCError);
    expect(isDefinedError(error)).toBe(false);
    expect(error).toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
      status: 413,
      message: '本文が大きすぎます',
    });
  });

  it.each([
    [502, '<html><h1>502 Bad Gateway</h1></html>', 'text/html'],
    [503, 'no healthy upstream', 'text/plain'],
    [429, '{"message":"Too Many Requests"}', 'application/json'],
    [500, 'Internal Server Error', 'text/plain'],
  ])(
    'API の手前が返した %i は、API のエラーにせず、届かなかったときと同じ失敗にする',
    async (status, body, type) => {
      respond(() => new Response(body, { status, headers: { 'content-type': type } }));

      const error = await api.notes.update(update).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(ORPCError);
    },
  );

  it.each([
    ['中身がなくても', null, undefined],
    ['HTML でも', '<html><h1>413 Request Entity Too Large</h1></html>', 'text/html'],
  ])(
    'API の手前が大きさの上限で断った 413 は、%s、API が断ったときと同じ「大きすぎる」のエラーにする',
    async (_, body, type) => {
      respond(
        () => new Response(body, { status: 413, headers: type ? { 'content-type': type } : {} }),
      );

      const error = await api.notes.update(update).catch((e: unknown) => e);

      expect(requestFailure(error, '分かりませんでした', jaErrorText)).toEqual({
        message: '本文が大きすぎます',
        unknown: false,
        loginRequired: false,
      });
    },
  );

  it('トークンの失効は DELETE /me/tokens/{id} を本文なしで送り、204 で終わる', async () => {
    const sent = respond(() => new Response(null, { status: 204 }));

    await expect(api.me.tokens.revoke({ tokenId: 't1' })).resolves.toBeUndefined();

    const [request] = sent;
    expect(request?.method).toBe('DELETE');
    expect(request?.url).toBe('http://api.test/api/v1/me/tokens/t1');
    expect(await request?.text()).toBe('');
  });

  it('トークンが見つからない 404 を、契約に定義した TOKEN_NOT_FOUND のエラーにする', async () => {
    respond(() => problem({ title: 'トークンが見つかりません', code: 'TOKEN_NOT_FOUND' }, 404));

    const error = await api.me.tokens.revoke({ tokenId: 't1' }).catch((e: unknown) => e);

    expect(isDefinedError(error)).toBe(true);
    expect(error).toMatchObject({ code: 'TOKEN_NOT_FOUND', status: 404 });
  });

  it('keepalive を付けると、ページを離れても送り終える要求にする', async () => {
    const sent = respond(() => Response.json(draft));

    await api.notes.update(update, { context: { keepalive: true } });
    await api.notes.update(update);

    expect(sent.map((r) => r.keepalive)).toEqual([true, false]);
  });

  it('渡したヘッダーを付けて送る', async () => {
    const sent = respond(() => Response.json({ ...draft, openSuggestions: 0 }));

    await createApiClient('http://api.test/api/v1', { cookie: 'session=s' }).notes.getDraft({
      id: 'n1',
    });

    expect(sent[0]?.headers.get('cookie')).toBe('session=s');
  });

  it('書いた人を渡すとヘッダーに添え、別の人がログインしていると断られたら、その人の書き込みが次に通るまで覚える', async () => {
    const other = respond(() => problem({ code: 'OTHER_USER', title: '変わりました' }, 409));
    await expect(api.notes.update(update, { context: { writer: 'u-1' } })).rejects.toThrow();
    expect(other[0]?.headers.get('x-knowledge-writer')).toBe('u-1');
    expect(isWriterReplaced('u-1')).toBe(true);

    const own = respond(() => Response.json(draft));
    await api.notes.update(update);
    expect(own[0]?.headers.has('x-knowledge-writer')).toBe(false);
    expect(isWriterReplaced('u-1')).toBe(true);
    await api.notes.update(update, { context: { writer: 'u-1' } });
    expect(isWriterReplaced('u-1')).toBe(false);
    // ログインしているのが u-1 だと分かったので、このタブで書いていたほかの人は替わっている
    expect(isWriterReplaced('u-2')).toBe(true);
  });

  it('別の人だと分かる前に送った保存が遅れて成功しても、前の人に戻さない', async () => {
    writerSignedIn('u-1', true);
    const started = new Promise<(response: Response) => void>((ready) => {
      vi.stubGlobal('fetch', () => new Promise<Response>((answer) => ready(answer)));
    });
    const pending = api.notes.update(update, { context: { writer: 'u-1' } });
    const answer = await started;
    respond(() => problem({ code: 'OTHER_USER', title: '変わりました' }, 409));
    await expect(api.notes.update(update, { context: { writer: 'u-1' } })).rejects.toThrow();
    answer(Response.json(draft));
    await pending;
    expect(isWriterReplaced('u-1')).toBe(true);
  });

  it('書いた人だと確かめたあとの断り方（食い違いなど）でも、その人がログインしていると覚える', async () => {
    writerSignedIn('u-1', false);
    respond(() => problem({ code: 'UNAUTHORIZED', title: '切れました' }, 401));
    await expect(api.notes.update(update, { context: { writer: 'u-1' } })).rejects.toThrow();
    expect(isWriterReplaced('u-1')).toBe(true);
    respond(() => problem({ code: 'NOT_FOUND', title: 'ありません' }, 404));
    await expect(api.notes.update(update, { context: { writer: 'u-1' } })).rejects.toThrow();
    expect(isWriterReplaced('u-1')).toBe(false);
  });
});
