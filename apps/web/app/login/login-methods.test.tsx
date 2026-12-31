// @vitest-environment jsdom
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '../../messages/en.json';
import ja from '../../messages/ja.json';
import { LoginMethods } from './login-methods';

const methods = vi.hoisted(() => ({ code: true, sso: true, mail: true }));
vi.mock('../../lib/api-server', () => ({
  serverApi: async () => ({
    auth: { methods: async () => methods },
    me: {
      get: async () => {
        if (me.current === null) throw new Error('ログインしていない');
        return me.current;
      },
    },
  }),
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  redirect: (path: string) => {
    throw new Error(`移す先 ${path}`);
  },
}));
/** ログインしている人。いなければ null */
const me = vi.hoisted(() => ({ current: null as { profileConfirmed: boolean } | null }));
const locale = vi.hoisted(() => ({ current: 'ja' as 'ja' | 'en' }));
const messages = { ja, en };
vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  browserApi: { auth: { requestCode: async () => undefined } },
}));
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale.current,
  getTranslations: async (namespace: 'Login' | 'LoginForm') =>
    createTranslator({ locale: locale.current, messages: messages[locale.current], namespace }),
}));

/** ログインの画面を開いたときの、SSO のリンク・アドレスの欄・知らせ */
async function open(
  params: { next?: string; sso?: string; confirm?: string },
  enabled: Partial<typeof methods> = {},
) {
  Object.assign(methods, { code: true, sso: true, mail: true }, enabled);
  document.body.innerHTML = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale.current} messages={messages[locale.current]}>
      {await LoginMethods({ searchParams: Promise.resolve(params) })}
    </NextIntlClientProvider>,
  );
  return {
    ssoHref: document.querySelector('a')?.getAttribute('href') ?? null,
    hasEmail: document.querySelector('input[name=email]') !== null,
    alert: document.querySelector('[role=alert]')?.textContent ?? null,
    status: document.querySelector('[role=status]')?.textContent ?? null,
  };
}

describe('ログインの方式', () => {
  it.each([
    [{ sso: false }, { ssoHref: null, hasEmail: true }],
    [{ code: false }, { ssoHref: '/api/v1/auth/oidc/start?next=%2F&locale=ja', hasEmail: false }],
    [{}, { ssoHref: '/api/v1/auth/oidc/start?next=%2F&locale=ja', hasEmail: true }],
  ])('設定した方式だけを出す（%o）', async (enabled, expected) => {
    expect(await open({}, enabled)).toMatchObject(expected);
  });

  it('SSO は戻り先を持って始める。ほかのサイトは指せない', async () => {
    expect((await open({ next: '/notes/1?x=1' })).ssoHref).toBe(
      '/api/v1/auth/oidc/start?next=%2Fnotes%2F1%3Fx%3D1&locale=ja',
    );
    expect((await open({ next: '//evil.example/' })).ssoHref).toBe(
      '/api/v1/auth/oidc/start?next=%2F&locale=ja',
    );
  });

  it('本人確認なら、ログイン中でも、わけを添えてログインの方式を出す。SSO には確かめ直すよう頼む', async () => {
    me.current = { profileConfirmed: true };
    const ssoHref = '/api/v1/auth/oidc/start?next=%2F&locale=ja&confirm=1';
    expect(await open({ confirm: '1' })).toMatchObject({ ssoHref, hasEmail: true });
    expect(document.body.textContent).toContain(ja.Login.confirm);
    expect(await open({ confirm: '1' }, { sso: false })).toMatchObject({ hasEmail: true });
    expect(document.body.textContent).toContain(ja.Login.confirm);
    me.current = null;
  });

  it('本人確認のわけは、コードを送ったあとも残す', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    document.elementFromPoint ??= () => null;
    me.current = { profileConfirmed: true };
    await open({ confirm: '1' });
    document.body.innerHTML = '';
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    const page = await LoginMethods({ searchParams: Promise.resolve({ confirm: '1' }) });
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="ja" messages={ja}>
          {page}
        </NextIntlClientProvider>,
      ),
    );
    await act(async () =>
      document
        .querySelector('form')
        ?.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true })),
    );
    expect(document.querySelector('input[name=email]')).toBeNull();
    expect(document.body.textContent).toContain(ja.Login.confirm);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    me.current = null;
  });

  it('SSO は画面の言語を持って始める', async () => {
    locale.current = 'en';
    expect((await open({})).ssoHref).toBe('/api/v1/auth/oidc/start?next=%2F&locale=en');
    locale.current = 'ja';
  });

  it('SSO でログインできなかったわけを説明する。承認待ちはエラーにしない', async () => {
    expect((await open({ sso: 'email' })).alert).toContain(
      '有効なメールアドレスを取得できなかった',
    );
    expect(await open({ sso: 'pending' })).toMatchObject({
      alert: null,
      status: expect.stringContaining('メールが届いたら'),
    });
    expect(await open({ sso: 'pending' }, { mail: false })).toMatchObject({
      status: expect.stringContaining('管理者に連絡し'),
    });
    expect(await open({ sso: '知らない値' })).toMatchObject({ alert: null, status: null });
  });

  it('同じアドレスのアカウントにつなぐ前は、確認コードの欄と、SSO でログインし直すリンクだけを出す', async () => {
    expect(await open({ sso: 'link_code', next: '/tags' })).toEqual({
      ssoHref: '/api/v1/auth/oidc/start?next=%2Ftags&locale=ja',
      hasEmail: false,
      alert: null,
      status: null,
    });
    expect(document.body.textContent).toContain('メールで届いた 6 桁の確認コード');
    // 前の人がログインしたままのブラウザーでも、戻り先へ移さずに入力させる
    me.current = { profileConfirmed: true };
    await open({ sso: 'link_code' });
    expect(document.body.textContent).toContain('メールで届いた 6 桁の確認コード');
    me.current = null;
    expect((await open({ sso: 'link_throttled' })).alert).toContain('しばらく待ってから');
    expect((await open({ sso: 'link_without_mail' })).alert).toContain('管理者に');
  });

  it('もうログインしている人は、戻り先へ移す。表示名がまだなら初回の画面へ、ほかのサイトへは移さない', async () => {
    me.current = { profileConfirmed: true };
    await expect(open({ next: '/tags' })).rejects.toThrow(/^移す先 \/tags$/);
    await expect(open({ next: '//evil.example/' })).rejects.toThrow(/^移す先 \/$/);
    me.current = { profileConfirmed: false };
    await expect(open({ next: '/tags' })).rejects.toThrow(/^移す先 \/welcome\?next=%2Ftags$/);
    me.current = null;
  });

  it('英語の文言で出す', async () => {
    locale.current = 'en';
    const { alert } = await open({ sso: 'failed' });
    locale.current = 'ja';
    expect(alert).toBe("Couldn't log in with SSO. Try again.");
    expect(document.body.textContent).toContain('Log in with SSO');
    expect(document.body.textContent).toContain('Send code');
    expect(document.body.textContent).not.toMatch(/[ぁ-んァ-ヶ一-龠]/);
  });
});
