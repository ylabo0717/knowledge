import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const me = vi.hoisted(() => ({ profileConfirmed: true, locale: null as string | null }));
const setCookie = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({ cookies: async () => ({ set: setCookie }) }));
vi.mock('../../../lib/api-server', () => ({
  serverApi: async () => ({ me: { get: async () => me } }),
  forPage: (_path: string, result: Promise<unknown>) => result,
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`移す先 ${path}`);
  },
}));

/** SSO から戻って /login/done を開く */
const open = (next: string) =>
  GET(new NextRequest(`http://localhost:3000/login/done?${new URLSearchParams({ next })}`));

describe('SSO でログインしたあと', () => {
  it('表示名を決めた人は戻り先へ、まだの人は戻り先を持って初回の画面へ移す', async () => {
    me.profileConfirmed = true;
    await expect(open('/tags?q=1')).rejects.toThrow(/^移す先 \/tags\?q=1$/);
    me.profileConfirmed = false;
    await expect(open('/tags?q=1')).rejects.toThrow(/^移す先 \/welcome\?next=%2Ftags%3Fq%3D1$/);
  });

  it('本人が選んだ言語を Cookie に写す。選んでいなければ、この端末の言語を変えない', async () => {
    me.profileConfirmed = true;
    await expect(open('/')).rejects.toThrow();
    expect(setCookie).not.toHaveBeenCalled();
    me.locale = 'en';
    await expect(open('/')).rejects.toThrow();
    expect(setCookie).toHaveBeenCalledWith('knowledge-locale', 'en', expect.anything());
    me.locale = null;
  });

  it('ほかのサイトへは移さない', async () => {
    me.profileConfirmed = true;
    await expect(open('//evil.example/')).rejects.toThrow(/^移す先 \/$/);
  });
});
