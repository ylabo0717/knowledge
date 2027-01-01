// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { until } from '../../../lib/testing/until';
import { ReadingBody } from './reading-body';

// jsdom は SVG の長さを計算しない
vi.mock('../../../lib/diagram-image', async (original) => ({
  ...(await original<typeof import('../../../lib/diagram-image')>()),
  diagramSize: () => ({ width: 1200, height: 800 }),
}));

let root: Root;
let resized: () => void;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom は大きさの変化と字の読み込みを知らせない
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  Object.defineProperty(document, 'fonts', {
    value: { ready: Promise.resolve() },
    configurable: true,
  });
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  Reflect.deleteProperty(document, 'fonts');
  vi.unstubAllGlobals();
});

const show = (html: string, locale: 'ja' | 'en' = 'ja') =>
  act(async () =>
    root.render(
      <WithMessages locale={locale}>
        <ReadingBody html={html} lang="ja" previews={[]} />
      </WithMessages>,
    ),
  );

it('横に送れる表だけ、列の見出しと続きのある方向を読み上げる', async () => {
  await show(
    '<table><thead><tr><th>氏名<button>概要</button></th><th></th><th><span class="katex"><math><mi>x</mi><annotation>x^2</annotation></math><span class="katex-html">x2</span></span></th><th>申請番号<sup><a data-footnote-ref>1</a></sup></th></tr></thead><tbody><tr><td>田中</td><td></td><td>4</td><td>1234567</td></tr></tbody></table>',
    'en',
  );
  const table = document.querySelector('table');
  if (!table) throw new Error('表がない');
  Object.defineProperty(table, 'scrollWidth', { value: 852 });
  Object.defineProperty(table, 'clientWidth', { value: 288, configurable: true });
  resized();
  expect(table.tabIndex).toBe(0);
  expect(table.getAttribute('role')).toBeNull();
  expect(table.getAttribute('aria-label')).toBe('氏名 x^2 申請番号');
  const description = () => document.getElementById(table.getAttribute('aria-describedby') ?? '');
  expect(table.closest('[lang]')?.getAttribute('lang')).toBe('ja');
  expect(description()?.lang).toBe('en');
  expect(description()?.textContent).toBe('Scroll right.');

  table.scrollLeft = 40;
  table.dispatchEvent(new Event('scroll'));
  expect(description()?.textContent).toBe('Scroll left or right.');
  table.scrollLeft = 564;
  table.dispatchEvent(new Event('scroll'));
  expect(description()?.textContent).toBe('Scroll left.');

  Object.defineProperty(table, 'clientWidth', { value: 852 });
  table.scrollLeft = 0;
  resized();
  expect(table.tabIndex).toBe(-1);
  expect(table.getAttribute('aria-label')).toBeNull();
  expect(table.getAttribute('aria-describedby')).toBeNull();
});

it('図の「拡大」のボタンは、本文の言語が違っても画面の言語で読み上げるよう lang を付ける', async () => {
  await show('<p>手順</p><div class="mermaid"><svg></svg></div>', 'en');
  const button = document.querySelector<HTMLElement>('.mermaid button');
  expect(button?.textContent).toBe('Enlarge');
  expect(button?.lang).toBe('en');
  expect(button?.closest('[lang="ja"]')?.className).toBe('note-body');
});

it('まだ読み込んでいない画像にも、縦横が書いてあれば「拡大」を付け、読み込めなくても外さない', async () => {
  await show(
    '<p><a href="/notes/1"><img src="/files/1/a.png" alt="構成" width="640" height="480" loading="lazy"></a></p>',
  );
  const button = document.querySelector<HTMLElement>('.figure-zoom > a + button');
  expect(button?.getAttribute('aria-label')).toContain('構成');

  button?.focus();
  await act(async () => document.querySelector('img')?.dispatchEvent(new Event('error')));
  expect(document.activeElement).toBe(button);
});

it('まだ読み込んでいない画像の「拡大」を押すと、書いてある縦横の大きさで開く', async () => {
  vi.stubGlobal('fetch', async () => new Response());
  await show(
    '<p><img src="/files/1/a.png" alt="構成" width="640" height="480" loading="lazy"></p>',
  );
  await act(async () => document.querySelector<HTMLElement>('.figure-zoom > button')?.click());
  const enlarged = document.querySelector('[role="dialog"] img');
  expect(enlarged?.getAttribute('width')).toBe('640');
  expect(enlarged?.getAttribute('height')).toBe('480');
});

it('小さくした写真で出ている画像も、「拡大」では本体を本体の縦横で開く', async () => {
  vi.stubGlobal('fetch', async () => new Response());
  await show(
    '<p><img src="/files/1/a.jpg" alt="配線" width="4000" height="3000" srcset="/files/1/a.jpg?variant=small 1600w, /files/1/a.jpg 4000w"></p>',
  );
  const shown = document.querySelector('img');
  if (!shown) throw new Error('画像がない');
  // ブラウザーが小さいほうを選んで読み込んだところ
  Object.defineProperties(shown, {
    currentSrc: { value: '/files/1/a.jpg?variant=small' },
    naturalWidth: { value: 1600 },
    naturalHeight: { value: 960 },
  });
  await act(async () => document.querySelector<HTMLElement>('.figure-zoom > button')?.click());
  const enlarged = document.querySelector('[role="dialog"] img');
  expect(enlarged?.getAttribute('src')).toMatch(/\/files\/1\/a\.jpg$/);
  expect(enlarged?.getAttribute('width')).toBe('4000');
  expect(enlarged?.getAttribute('height')).toBe('3000');
});

it('縦横を画素より小さく書いた画像（「使い方」の写真）は、「拡大」で画素の縦横まで大きくできる', async () => {
  vi.stubGlobal('fetch', async () => new Response());
  await show('<p><img src="/help/a.png" alt="画面" width="1280" height="800"></p>');
  const shown = document.querySelector('img');
  if (!shown) throw new Error('画像がない');
  Object.defineProperties(shown, { naturalWidth: { value: 2560 }, naturalHeight: { value: 1600 } });
  await act(async () => document.querySelector<HTMLElement>('.figure-zoom > button')?.click());
  const enlarged = document.querySelector('[role="dialog"] img');
  expect(enlarged?.getAttribute('width')).toBe('2560');
  expect(enlarged?.getAttribute('height')).toBe('1600');
});

it('読み込めなかった画像の「拡大」を押すと、画像の代わりに、表示できないことを出す', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
  await show('<p><img src="/files/1/a.png" alt="構成" width="640" height="480"></p>');
  await act(async () => document.querySelector('img')?.dispatchEvent(new Event('error')));
  await act(async () => document.querySelector<HTMLElement>('.figure-zoom > button')?.click());
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain('表示できません');
  expect(dialog?.querySelector('img')).toBeNull();
});

it.each([
  ['縦横が書いてあれば「拡大」を付ける', ' width="640" height="480"', 1],
  ['縦横がなければ「拡大」を付けない', '', 0],
])('開いたときに、もう読み込みに失敗していた画像: %s', async (_, size, buttons) => {
  const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
  await show(`<p><img src="/files/1/a.png" alt="構成"${size}></p>`);
  expect(document.querySelectorAll('.note-body button')).toHaveLength(buttons);
  complete.mockRestore();
});

it('縦横の書いていない画像には、読み込めるまで「拡大」を付けない', async () => {
  await show('<p><img src="/files/1/a.png" alt="構成"></p>');
  expect(document.querySelector('.note-body button')).toBeNull();
});

it('印刷の前に、まだ読み込んでいない画像を読み込ませる', async () => {
  await show('<p><img src="/files/1/a.png" alt="" width="640" height="480" loading="lazy"></p>');
  window.dispatchEvent(new Event('beforeprint'));
  expect(document.querySelector('img')?.getAttribute('loading')).toBe('eager');
});

it('同じリンク内の小さな図と大きな図に個別の拡大操作を添え、2枚目の図を開く', async () => {
  vi.stubGlobal('fetch', async () => new Response());
  await show(
    '<p><a href="/"><img width="28" height="28" src="/a.png" alt="ランプ"> <img width="640" height="480" src="/b.png" alt="画面"></a></p>',
  );
  const buttons = [...document.querySelectorAll<HTMLElement>('.figure-zoom > button')];
  expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
    expect.stringContaining('ランプ'),
    expect.stringContaining('画面'),
  ]);
  expect(buttons[1]?.textContent).toContain('画面');
  expect(document.querySelectorAll('.figure-zoom > a > img')).toHaveLength(2);
  await act(async () => buttons[1]?.click());
  expect(document.querySelector('[role="dialog"] img')?.getAttribute('width')).toBe('640');
});

it('同じリンク内で代替テキストのない図も、見える番号と同じ名前で区別できる', async () => {
  await show(
    '<p><a href="/"><img width="28" height="28" src="/a.png" alt=""> <img width="640" height="480" src="/b.png" alt=""></a></p>',
  );
  const buttons = [...document.querySelectorAll('.figure-zoom > button')];
  const labels = buttons.map((button) => button.textContent);
  expect(labels).toEqual(['1 枚目を拡大', '2 枚目を拡大']);
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(labels);
});

it('3点の図で、画像とソースのコピー、拡大の操作名がそれぞれの図を指す', async () => {
  const html =
    '<div class="mermaid"><svg></svg><div class="diagram-actions"><button class="diagram-copy" data-copy="image">画像をコピー</button><button class="diagram-copy" data-copy="source">ソースをコピー</button></div></div>';
  await show(html.repeat(3));
  expect(
    [...document.querySelectorAll('.diagram-actions button')].map((b) =>
      b.getAttribute('aria-label'),
    ),
  ).toEqual(
    [1, 2, 3].flatMap((number) => [
      `図 ${number} の画像をコピー`,
      `図 ${number} のソースをコピー`,
      `図 ${number} を拡大`,
    ]),
  );
});

describe('拡大したまま前後の図へ移る', () => {
  const photo = (name: string) =>
    `<p><img src="/files/1/${name}.png" alt="${name}" width="640" height="480"></p>`;
  const open = async (...names: string[]) => {
    vi.stubGlobal('fetch', async () => new Response());
    await show(names.map(photo).join(''));
    await act(async () => document.querySelector<HTMLElement>('.figure-zoom > button')?.click());
  };
  const dialog = () => document.querySelector('[role="dialog"]');
  const button = (name: string) =>
    [...(dialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === name);
  const arrow = (init: KeyboardEventInit = {}) =>
    act(async () =>
      dialog()
        ?.querySelector('section')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, ...init }),
        ),
    );

  it('図が 1 つなら、前後へ移るボタンも何枚目かも出さない', async () => {
    await open('電源');
    expect(button('次へ')).toBeUndefined();
    expect(dialog()?.textContent).not.toContain('1 / 1');
  });

  it('次の図でも、いま読めるかを確かめてから出す', async () => {
    await open('電源', '完了');
    const fetched = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetched);
    await act(async () => button('次へ')?.click());
    expect(fetched).toHaveBeenCalledWith(
      expect.stringMatching(/完了|%E5%AE%8C%E4%BA%86/),
      expect.objectContaining({ method: 'HEAD', cache: 'no-store' }),
    );
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('表示できません');
  });

  it('拡大して横に隠れている間は、矢印のキーを図を送るのに残す。修飾キーと一緒のときも移らない', async () => {
    await open('電源', '完了');
    const area = dialog()?.querySelector('section');
    if (!area) throw new Error('図の枠がない');
    Object.defineProperty(area, 'scrollWidth', { value: 900, configurable: true });
    await arrow();
    expect(dialog()?.querySelector('h2')?.textContent).toBe('電源');
    Reflect.deleteProperty(area, 'scrollWidth');
    await arrow({ altKey: true });
    expect(dialog()?.querySelector('h2')?.textContent).toBe('電源');
    await arrow();
    expect(dialog()?.querySelector('h2')?.textContent).toBe('完了');
  });

  it.each([
    { name: '指 1 本で払うと次へ移る', fingers: [1], scale: 1, title: '完了' },
    { name: '2 本指では移らない', fingers: [2], scale: 1, title: '電源' },
    { name: '途中で 2 本目を置くと移らない', fingers: [1, 2], scale: 1, title: '電源' },
    { name: 'ページを拡大している間は移らない', fingers: [1], scale: 2, title: '電源' },
  ])('$name', async ({ fingers, scale, title }) => {
    vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { scale }));
    await open('電源', '完了');
    const touch = (type: string, x: number, touches: number) =>
      act(async () => {
        const at = { clientX: x, clientY: 200 };
        const init = { touches: Array(touches).fill(at), changedTouches: [at] };
        dialog()
          ?.querySelector('section')
          ?.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), init));
      });
    for (const count of fingers) await touch('touchstart', 300, count);
    await touch('touchend', 100, 0);
    expect(dialog()?.querySelector('h2')?.textContent).toBe(title);
  });

  it('タイトルを押してフォーカスがダイアログ自身に移っても、矢印のキーで移れる', async () => {
    await open('電源', '完了');
    await act(async () =>
      dialog()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
    );
    expect(dialog()?.querySelector('h2')?.textContent).toBe('完了');
  });

  it('拡大している間に本文が差し替わっても、見ていた図の次へ移る', async () => {
    await open('電源', '運転', '完了');
    await act(async () => button('次へ')?.click());
    await show(['電源', '運転', '完了'].map(photo).join('<hr>'));
    await act(async () => button('次へ')?.click());
    expect(dialog()?.querySelector('h2')?.textContent).toBe('完了');
  });

  it('1 つのリンクにある縦横のない画像は、後ろから読み込めても本文の順に移る', async () => {
    vi.stubGlobal('fetch', async () => new Response());
    await show(
      '<p><a href="https://example.com"><img src="/files/1/a.png" alt="前の図"><img src="/files/1/b.png" alt="後ろの図"></a></p>',
    );
    for (const name of ['後ろの図', '前の図']) {
      const image = document.querySelector<HTMLImageElement>(`img[alt="${name}"]`);
      if (!image) throw new Error('画像がない');
      Object.defineProperty(image, 'naturalWidth', { value: 640, configurable: true });
      await act(async () => image.dispatchEvent(new Event('load')));
    }
    await act(async () => document.querySelector<HTMLElement>('.figure-zoom > button')?.click());
    expect(dialog()?.querySelector('h2')?.textContent).toBe('前の図');
    await act(async () => button('次へ')?.click());
    expect(dialog()?.querySelector('h2')?.textContent).toBe('後ろの図');
  });

  it.each([
    { name: '画像', figure: photo('完了'), focused: '「完了」を拡大' },
    {
      name: 'Mermaid の図',
      figure: '<div class="mermaid"><svg viewBox="0 0 40 30"></svg></div>',
      focused: '図 1 を拡大',
    },
  ])(
    '移ってから閉じると、その図を見せ、フォーカスの戻る「拡大」を画面の中に残す（$name）',
    async ({ figure, focused }) => {
      const shown: [Element, ScrollLogicalPosition | undefined][] = [];
      vi.stubGlobal('scrollBy', vi.fn());
      Element.prototype.scrollIntoView = function (this: Element, arg) {
        const { block } = arg as ScrollIntoViewOptions;
        shown.push([this, block]);
      };
      vi.stubGlobal('fetch', async () => new Response());
      await show(photo('電源') + figure);
      await act(async () => document.querySelector<HTMLElement>('.figure-zoom > button')?.click());
      await act(async () => button('次へ')?.click());
      await act(async () => button('閉じる')?.click());
      // 図を真ん中に見せたあと、図の上か下にある「拡大」が画面の外なら、見える所まで送る
      await until(() => expect(shown).toHaveLength(2));
      const last = document.querySelector(`[aria-label="${focused}"]`);
      expect(document.activeElement).toBe(last);
      expect(shown[0]?.[0]).toBe(last?.closest('.figure-zoom, .mermaid'));
      expect(shown[1]?.[0]).toBe(last);
      expect(shown.map(([, block]) => block)).toEqual(['center', 'nearest']);
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    },
  );
});
