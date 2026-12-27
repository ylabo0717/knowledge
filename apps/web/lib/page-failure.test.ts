import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './api';
import { pageFailure, sectionData } from './page-failure';

const problem = (code: string, status: number) =>
  new Response(JSON.stringify({ type: 'about:blank', title: '断った', status, code }), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  });

const api = createApiClient('http://api.test/api/v1');

/** API がそう応答したときに、コメントの一覧の取得が投げるエラー */
async function errorOf(respond: () => Response | Promise<Response>): Promise<unknown> {
  vi.stubGlobal('fetch', async () => respond());
  return api.comments.list({ id: 'n-1' }).then(
    () => expect.unreachable('取得は失敗するはず'),
    (error: unknown) => error,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pageFailure', () => {
  it('ログインが切れていれば（401）、ログインし直させる', async () => {
    expect(pageFailure(await errorOf(() => problem('UNAUTHORIZED', 401)))).toBe('login');
  });

  it('読めない・ないノートなら（404）、見つからない画面にする', async () => {
    expect(pageFailure(await errorOf(() => problem('NOT_FOUND', 404)))).toBe('not-found');
  });

  it('読めない・ない本でも（404）、見つからない画面にする', async () => {
    vi.stubGlobal('fetch', async () => problem('BOOK_NOT_FOUND', 404));
    const failure = await api.books
      .get({ id: 'b-1' })
      .then(() => expect.unreachable('取得は失敗するはず'), pageFailure);
    expect(failure).toBe('not-found');
  });

  it('API の不調（500）と通信の失敗は、ほかの失敗', async () => {
    expect(pageFailure(await errorOf(() => new Response('', { status: 500 })))).toBe('other');
    expect(
      pageFailure(
        await errorOf(() => {
          throw new TypeError('fetch failed');
        }),
      ),
    ).toBe('other');
  });

  it('契約にない 401 は、ログインし直させない（同じ口の決まった応答だけを見分ける）', () => {
    expect(pageFailure(new Error('UNAUTHORIZED'))).toBe('other');
  });
});

describe('sectionData', () => {
  const comments = (respond: () => Response | Promise<Response>) => {
    vi.stubGlobal('fetch', async () => respond());
    return sectionData(api.comments.list({ id: 'n-1' }));
  };

  it('取れれば中身を返す', async () => {
    const shown = await comments(() => Response.json({ comments: [], commentVersion: 'empty' }));
    expect(shown).toEqual({ comments: [], commentVersion: 'empty' });
  });

  it('API の不調（500）や通信の失敗では投げずに null を返し、その欄だけを読み込み直させる', async () => {
    expect(await comments(() => new Response('', { status: 500 }))).toBeNull();
    expect(
      await comments(() => {
        throw new TypeError('fetch failed');
      }),
    ).toBeNull();
  });

  it('ログインが切れた・読めなくなったときは欄で受けずに投げ、ページの扱い（ログインし直す・見つからない画面）に任せる', async () => {
    const signedOut = await comments(() => problem('UNAUTHORIZED', 401)).then(
      () => expect.unreachable('投げるはず'),
      pageFailure,
    );
    const gone = await comments(() => problem('NOT_FOUND', 404)).then(
      () => expect.unreachable('投げるはず'),
      pageFailure,
    );
    expect([signedOut, gone]).toEqual(['login', 'not-found']);
  });
});
