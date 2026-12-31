// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendUsage = vi.hoisted(() => vi.fn());
vi.mock('../lib/usage-recorder', () => ({ sendUsage, newUsageId: () => 'usage' }));

import { wordsIn } from '../i18n/testing';
import GlobalError from './global-error';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // <html> ごと描くので、文書の全体に描く
  root = createRoot(document);
});
afterEach(async () => {
  await act(async () => root.unmount());
  // biome-ignore lint/suspicious/noDocumentCookie: このテストが書いた Cookie を消す
  document.cookie = 'knowledge-locale=; Max-Age=0';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sendUsage.mockReset();
});

const show = async (error: unknown = new Error('見せない')) => {
  const failed = vi.spyOn(console, 'error');
  await act(async () => root.render(<GlobalError error={error} />));
  // 中で使う部品の文言を渡し忘れると、名前（Common.…）がそのまま出て、ここにエラーが出る
  expect(failed).not.toHaveBeenCalled();
};
const languages = (...tags: string[]) =>
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(tags);

describe('画面の全体が落ちたときの案内', () => {
  it.each([
    ['ja', ['ja-JP', 'en']],
    ['en', ['en-US', 'ja']],
  ] as const)('ブラウザーの言語（%s）で、何が起きたかと次の操作を出す', async (locale, tags) => {
    languages(...tags);
    await show();
    const t = wordsIn('ErrorPage', locale);
    expect(document.documentElement.lang).toBe(locale);
    expect(document.title).toBe(`${t('title')} | knowledge`);
    expect(document.querySelector('h1')?.textContent).toBe(t('title'));
    expect(document.body.textContent).toContain(t('description'));
    expect(document.querySelector('button')?.textContent).toBe(t('reload'));
    // 落ちた画面の状態を引き継がないよう、画面の中での移動ではなく、読み込み直すリンクにする
    expect(document.querySelector('a[href="/"]')?.textContent).toBe(t('home'));
  });

  it('設定で選んだ言語を、ブラウザーの言語より先に使う', async () => {
    languages('ja');
    // biome-ignore lint/suspicious/noDocumentCookie: 選んだ言語の Cookie がある状態を作る
    document.cookie = 'knowledge-locale=en';
    await show();
    expect(document.documentElement.lang).toBe('en');
  });

  it('エラーの中身を出さず、サーバーのログと突き合わせる番号だけを出す', async () => {
    languages('ja');
    await show(Object.assign(new Error('接続先 db.example.com'), { digest: '12345' }));
    expect(document.body.textContent).toContain(
      wordsIn('ErrorPage')('contact', { digest: '12345' }),
    );
    expect(document.documentElement.outerHTML).not.toContain('db.example.com');
  });

  it('番号のないエラー（ブラウザーで起きたものや、Error でないもの）では、番号の行を出さない', async () => {
    languages('ja');
    await show('文字列');
    expect(document.querySelectorAll('main p')).toHaveLength(1);
    expect(document.documentElement.outerHTML).not.toContain('文字列');
  });

  it('「再読み込み」で、ページを読み込み直す', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    await show();
    await act(async () => document.querySelector('button')?.click());
    expect(reload).toHaveBeenCalledOnce();
  });

  it('進めなかったことを、ほかのエラーの画面と同じように記録する', async () => {
    await show();
    expect(sendUsage).toHaveBeenCalledWith({ id: 'usage', kind: 'stumble', code: 'PAGE_ERROR' });
  });

  it('ブラウザーの外で描くときは、日本語で出す', () => {
    expect(renderToString(<GlobalError error={null} />)).toContain('<html lang="ja">');
  });
});
