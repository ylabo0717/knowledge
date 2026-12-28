// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { BodyCopy } from './body-copy';
import { HeadingLinks } from './notes/[id]/heading-links';

let root: Root;
let container: HTMLElement;
let article: HTMLElement;
const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  writeText.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  container = document.createElement('div');
  article = document.createElement('article');
  article.className = 'note-body';
  article.dataset.headingLinks = '';
  article.innerHTML = `
    <h2><a class="heading-anchor" href="#a"></a>見出し</h2>
    <div class="code-block"><button class="code-copy">コピー</button><pre><code>x</code></pre></div>`;
  document.body.append(container, article);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  article.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = (children: ReactNode) =>
  act(async () => root.render(<WithMessages>{children}</WithMessages>));
const click = (selector: string) =>
  act(async () => article.querySelector<HTMLElement>(selector)?.click());
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
const announced = () => container.querySelector('[role="status"]')?.textContent;

describe.each([
  {
    name: '本文のコピーのボタン',
    pressed: '.code-copy',
    page: () => <BodyCopy />,
    copied: 'コピーしました',
  },
  {
    name: '見出しのリンク',
    pressed: 'a.heading-anchor',
    page: (revision: number) => <HeadingLinks id="n-1" revision={revision} />,
    copied: 'リンクをコピーしました',
  },
])('$name', ({ pressed, page, copied }) => {
  const shown = () => article.querySelector<HTMLElement>(pressed)?.dataset.copied !== undefined;

  it('結果を出している間に画面を外したら、あとから画面を書き換えない', async () => {
    await render(page(1));
    await click(pressed);
    await act(async () => root.unmount());
    // テストの終わりと同じく、window がなくなったあとに時間を進める。画面を書き換えようとすると落ちる
    vi.stubGlobal('window', undefined);
    expect(() => vi.advanceTimersByTime(2_000)).not.toThrow();
  });

  it('結果を出している間に画面を外すと、すぐ元に戻す', async () => {
    await render(page(1));
    const before = article.innerHTML;
    await click(pressed);
    expect(shown()).toBe(true);
    await act(async () => root.unmount());
    expect(article.innerHTML).toBe(before);
  });

  it('写し終える前に画面を外したら、写し終えても結果を出さない', async () => {
    let finish = () => {};
    writeText.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await render(page(1));
    await click(pressed);
    await act(async () => root.unmount());
    await act(async () => finish());
    expect(shown()).toBe(false);
    vi.stubGlobal('window', undefined);
    expect(() => vi.advanceTimersByTime(2_000)).not.toThrow();
  });

  it('クリップボードを使えないブラウザーでは、写せなかったと出す', async () => {
    vi.stubGlobal('navigator', {});
    await render(page(1));
    await click(pressed);
    expect(shown()).toBe(true);
    expect(announced()).toBe('コピーできませんでした');
  });

  it('結果を出している間にページが読み直されても、決めた時間まで出しておく', async () => {
    await render(page(1));
    await click(pressed);
    await pass(1_999);
    await render(page(2));
    expect(shown()).toBe(true);
    expect(announced()).toBe(copied);
    await pass(1);
    expect(shown()).toBe(false);
    expect(announced()).toBe('');
  });
});

it('ノートが公開し直されたあとに押すと、新しい版の番号を付けたリンクを写す', async () => {
  await render(<HeadingLinks id="n-1" revision={1} />);
  await render(<HeadingLinks id="n-1" revision={2} />);
  await click('a.heading-anchor');
  expect(writeText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('revision=2'));
});
