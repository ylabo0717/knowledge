// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act, type ReactNode } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { whenSignedIn } from '../../lib/signed-in';
import { asksBeforeUnload } from '../../lib/testing/asks-before-unload';
import { UnsavedMark } from '../../lib/unsaved-mark';
import { LanguageSwitch } from './language-switch';
import { LoginForm, SsoLinkForm } from './login-form';

const auth = vi.hoisted(() => ({ requestCode: vi.fn(), login: vi.fn() }));
vi.mock('../../lib/api', () => ({ browserApi: { auth } }));
/** ページを読み込み直すか移るときの Cookie */
let cookieOnLeave: string | null;
/** ページを読み込み直すか移るときに、本の編集などに残った変更のためにブラウザーが確かめるか */
let askedOnLeave: boolean | null;
const leave = () => {
  cookieOnLeave = document.cookie;
  askedOnLeave = asksBeforeUnload();
};
const reload = vi.fn(leave);
const replace = vi.fn(leave);

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('location', { protocol: 'http:', search: '?next=%2Ftags', reload, replace });
  // 送り直せるまでの秒読みを進めない
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // jsdom は大きさの変化を知らせず、点から要素を探せない
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  document.elementFromPoint ??= () => null;
  // biome-ignore lint/suspicious/noDocumentCookie: 前のテストが書いた Cookie を消す
  document.cookie = 'knowledge-locale=; Max-Age=0';
  cookieOnLeave = null;
  askedOnLeave = null;
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const show = (children: ReactNode) =>
  act(async () =>
    root.render(
      <WithMessages locale="en">
        {children}
        <UnsavedMark />
      </WithMessages>,
    ),
  );

/** 入力欄に書く。React が変わったと気づくよう、要素の元の設定の仕方を使う */
const type = (value: string) =>
  act(async () => {
    const input = document.querySelector('input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });

it.each([
  { moved: false, expected: 'メール欄に焦点を合わせる' },
  { moved: true, expected: '先に移した焦点を奪わない' },
])('ログイン画面の読み込み後、$expected', async ({ moved }) => {
  await act(async () => root.unmount());
  const other = document.body.appendChild(document.createElement('button'));
  const container = document.body.appendChild(document.createElement('div'));
  const page = (
    <WithMessages>
      <LoginForm />
    </WithMessages>
  );
  container.innerHTML = renderToString(page);
  const email = container.querySelector('input[name="email"]');
  expect(email?.matches(':disabled')).toBe(true);
  if (moved) other.focus();
  await act(async () => {
    root = hydrateRoot(container, page);
  });
  expect(email?.matches(':enabled')).toBe(true);
  expect(document.activeElement).toBe(moved ? other : email);
});

it('SSO と並ぶときは SSO を主なボタンにし、コードを送ったあとはコードの欄だけを出す', async () => {
  auth.requestCode.mockResolvedValue(undefined);
  await show(<LoginForm sso={<a href="/sso">SSO</a>} />);
  const primary = () => document.querySelectorAll('button.bg-primary').length;
  expect(document.querySelector('a[href="/sso"]')).not.toBeNull();
  expect(primary()).toBe(0);
  await type('alice@example.com');
  await act(async () => document.querySelector('form')?.requestSubmit());
  expect(document.querySelector('a[href="/sso"]')).toBeNull();
  expect(primary()).toBe(1);
});

/** 秒読みを終えてから、「コードを送り直す」を押す */
const resend = async () => {
  for (let i = 0; i < 30; i++)
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
  await act(async () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Resend code')?.click(),
  );
};

describe('使えないアドレスを断られたとき', () => {
  const refuse = async (guide: string) => {
    auth.requestCode.mockRejectedValueOnce(
      new ORPCError('EMAIL_DOMAIN_NOT_ALLOWED', { status: 422, defined: true, data: { guide } }),
    );
    await show(<LoginForm />);
    await type('alice@other.example');
    await act(async () => document.querySelector('form')?.requestSubmit());
  };
  const alertLines = () =>
    [...document.querySelectorAll('[role=alert] p')].map((line) => line.textContent);
  const refused = 'Enter an email address from an allowed domain';

  it('管理者が決めた案内を、書いたとおりの文字で添える。送り直すと消える', async () => {
    const guide = 'Use <b>@example.com</b>.\nAsk the help desk.';
    await refuse(guide);
    expect(alertLines()).toEqual([refused, guide]);
    auth.requestCode.mockRejectedValueOnce(new Error('HTTP 502'));
    await act(async () => document.querySelector('form')?.requestSubmit());
    expect(alertLines()).toEqual(["Couldn't log in. Wait a while, then try again."]);
  });

  it('決めるまでは、いままでどおりの知らせだけを出す', async () => {
    await refuse('');
    expect(alertLines()).toEqual([refused]);
  });

  it('コードを送ったあとに使えなくなっていれば、送り直したときにも案内を添える', async () => {
    auth.requestCode.mockResolvedValueOnce(undefined).mockRejectedValueOnce(
      new ORPCError('EMAIL_DOMAIN_NOT_ALLOWED', {
        status: 422,
        defined: true,
        data: { guide: 'Use @new.example.' },
      }),
    );
    await show(<LoginForm />);
    await type('alice@example.com');
    await act(async () => document.querySelector('form')?.requestSubmit());
    await resend();
    expect(alertLines()).toEqual([refused, 'Use @new.example.']);
  });
});

describe('ログインの画面の言語', () => {
  it('選ぶと、この端末に残してからページごと読み込み直す。いまの言語も記録し、読み込み直さない', async () => {
    await show(<LanguageSwitch />);
    const button = (name: string) =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === name);
    expect(button('English')?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => button('English')?.click());
    expect(document.cookie).toContain('knowledge-locale=en');
    expect(reload).not.toHaveBeenCalled();
    await act(async () => button('日本語')?.click());
    expect(reload).toHaveBeenCalledOnce();
    expect(cookieOnLeave).toBe('knowledge-locale=ja');
    expect(askedOnLeave).toBe(false);
  });

  it('コードのメールとログインに同じ画面の言語を送る', async () => {
    auth.requestCode.mockResolvedValue(undefined);
    // 本人は前に日本語を選んでいる
    auth.login.mockResolvedValue({ id: 'u-1', profileConfirmed: true, locale: 'ja' });
    // 前の人の原稿を、ページを離れるときに送らせない
    const signedIn = vi.fn(() => expect(replace).not.toHaveBeenCalled());
    whenSignedIn(signedIn);
    await show(<LoginForm />);
    await type('alice@example.com');
    await act(async () => document.querySelector('form')?.requestSubmit());
    expect(auth.requestCode).toHaveBeenCalledWith({ email: 'alice@example.com', locale: 'en' });
    await type('123456');
    expect(auth.login).toHaveBeenCalledWith({ code: '123456', locale: 'en' });
    // 本人が選んだ言語を Cookie に写してから、戻り先へ移る
    expect(signedIn).toHaveBeenCalledWith('u-1');
    expect(replace).toHaveBeenCalledWith('/tags');
    expect(cookieOnLeave).toBe('knowledge-locale=ja');
    expect(askedOnLeave).toBe(false);
  });
});

describe('SSO のアカウントをつなぐ前の確認', () => {
  it('届いたコードがそろうとすぐに送り、合えば戻り先へ移る。コードはこの画面からは送り直さない', async () => {
    auth.login.mockResolvedValue({ id: 'u-1', profileConfirmed: true, locale: 'ja' });
    await show(<SsoLinkForm startHref="/start" />);
    expect(document.querySelector('a')?.getAttribute('href')).toBe('/start');
    expect(document.querySelectorAll('button')).toHaveLength(1);
    await type('123456');
    expect(auth.login).toHaveBeenCalledWith({ code: '123456', locale: 'en' });
    expect(auth.requestCode).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith('/tags');
  });
});

describe('コードを確かめられなかったとき', () => {
  /** コードを入れる段まで進み、failure でログインに失敗させる */
  const enterCode = async (failure: Error) => {
    auth.requestCode.mockResolvedValue(undefined);
    auth.login.mockRejectedValue(failure);
    await show(<LoginForm />);
    await type('alice@example.com');
    await act(async () => document.querySelector('form')?.requestSubmit());
    await type('123456');
  };
  const code = () => document.querySelector('input');

  it.each([
    ['届かなければ', new Error('HTTP 502'), "Couldn't log in. Wait a while, then try again."],
    [
      '試しすぎなら',
      new ORPCError('TOO_MANY_LOGIN_ATTEMPTS', { status: 429, defined: true }),
      'Too many login attempts. Wait a while, then try again.',
    ],
  ])(
    '%s、打ったコードを残し、違うコードの見た目にせず、同じコードで送り直せる',
    async (_, failure, message) => {
      await enterCode(failure);
      expect(document.querySelector('[role=alert]')?.textContent).toBe(message);
      expect(code()?.value).toBe('123456');
      expect(code()?.getAttribute('aria-invalid')).toBeNull();
      expect(document.activeElement).toBe(code());

      auth.login.mockResolvedValue({ profileConfirmed: true, locale: null });
      await act(async () => document.querySelector('form')?.requestSubmit());
      expect(auth.login).toHaveBeenLastCalledWith({ code: '123456', locale: 'en' });
      expect(replace).toHaveBeenCalledWith('/tags');
    },
  );

  it('照合の上限は、再送の秒読みとは別に翌日の時刻まで示す', async () => {
    await enterCode(
      new ORPCError('TOO_MANY_LOGIN_ATTEMPTS', {
        status: 429,
        defined: true,
        data: new Date(2026, 11, 28, 13, 5, 7),
      }),
    );
    expect(document.querySelector('[role=alert]')?.textContent).toContain(
      'Too many code checks. Try again on Dec 28',
    );
    expect(document.querySelector('[role=alert]')?.textContent).toContain('1:05:07');
    expect(document.body.textContent).toContain('Resend code (in 30 seconds)');
  });

  it('送信の上限は初回も送り直しも送信を再開できる時刻を示す', async () => {
    const limited = new ORPCError('TOO_MANY_LOGIN_ATTEMPTS', {
      status: 429,
      defined: true,
      data: new Date(2026, 11, 27, 13, 5, 7),
    });
    auth.requestCode
      .mockRejectedValueOnce(limited)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(limited);
    await show(<LoginForm />);
    await type('alice@example.com');
    const send = () => act(async () => document.querySelector('form')?.requestSubmit());
    await send();
    const alert = () => document.querySelector('[role=alert]')?.textContent;
    expect(alert()).toContain('Too many code requests. Request another code on Dec 27');
    await send();
    await resend();
    expect(alert()).toContain('Too many code requests. Request another code on Dec 27');
    await type('1');
    expect(alert()).toContain('Too many code requests. Request another code on Dec 27');
    expect(document.body.textContent).not.toContain('Resend code (in');
    auth.login.mockRejectedValueOnce(new ORPCError('LOGIN_FAILED', { status: 401, defined: true }));
    await type('123456');
    expect(document.body.textContent).toContain('enter it again');
    expect(document.body.textContent).toContain(
      'Too many code requests. Request another code on Dec 27',
    );
    expect(document.body.textContent).not.toContain('Resend code (in');
  });

  it('違うコードなら、マスを赤くして空にし、打ち直せるよう欄にフォーカスを置く', async () => {
    await enterCode(new ORPCError('LOGIN_FAILED', { status: 401, defined: true }));
    expect(document.querySelector('[role=alert]')?.textContent).toContain('enter it again');
    expect(code()?.value).toBe('');
    expect(code()?.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(code());
    auth.login.mockResolvedValue({ id: 'u-1', profileConfirmed: true, locale: null });
    await type('654321');
    expect(auth.requestCode).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith('/tags');
  });
});
