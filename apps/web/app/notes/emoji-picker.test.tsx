// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { EmojiEntry, WrittenEmoji } from '../../lib/emoji-table';

const load = vi.hoisted(() => vi.fn<() => Promise<EmojiEntry[]>>());
const written = vi.hoisted(() => ({ table: null as null | WrittenEmoji }));
const real = vi.hoisted(() => ({
  load: null as null | typeof import('../../lib/emoji-table').loadEmoji,
}));
vi.mock('../../lib/emoji-table', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/emoji-table')>();
  real.load = actual.loadEmoji;
  written.table = await actual.loadWrittenEmoji('ja');
  return { ...actual, loadEmoji: load, loadWrittenEmoji: async () => written.table };
});

import { EmojiPicker } from './emoji-picker';

const table = { ja: (await real.load?.('ja')) ?? [], en: (await real.load?.('en')) ?? [] };

const onChange = vi.fn();
let root: Root;
async function show({
  emoji = null,
  locale = 'ja',
}: {
  emoji?: string | null;
  locale?: 'ja' | 'en';
} = {}) {
  await act(async () =>
    root.render(
      <WithMessages locale={locale}>
        <EmojiPicker emoji={emoji} onChange={onChange} />
      </WithMessages>,
    ),
  );
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  onChange.mockReset();
  load.mockReset().mockResolvedValue(table.ja);
  // jsdom は浮く面を開けず、隠れたままとみなしてフォーカスを移さないので、見えていることにする
  document.head.innerHTML = '<style>[popover] { display: grid !important }</style>';
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.head.replaceChildren();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const nameOf = (el: Element) => el.getAttribute('aria-label') ?? el.textContent ?? '';
const find = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button')].find((el) => nameOf(el) === name);
async function press(name: string) {
  const el = find(name);
  if (el === undefined) throw new Error(`「${name}」がない`);
  await act(async () => {
    el.focus();
    el.click();
  });
}
const open = () => press('絵文字を選ぶ');
const field = () => {
  const input = document.querySelector<HTMLInputElement>('[role=dialog] input');
  if (input === null) throw new Error('探す欄がない');
  return input;
};
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field(), text);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
/** いま並んでいる絵文字 */
const shown = () => [...document.querySelectorAll('[role=dialog] li')].map((li) => li.textContent);
const status = () => document.querySelector('[role=dialog] [role=status]')?.textContent;
const alert = () => document.querySelector('[role=dialog] [role=alert]')?.textContent;
const selectedTab = () => document.querySelector('[role=tab][aria-selected=true]')?.ariaLabel;

it('開くまで絵文字の表を読まず、開くと「おすすめ」を並べる。選ぶとその絵文字を渡して閉じる', async () => {
  await show();
  expect(load).not.toHaveBeenCalled();
  await open();
  expect(selectedTab()).toBe('おすすめ');
  expect(shown()).toContain('🚀');
  await press('ロケット');
  expect(onChange.mock.calls).toEqual([['🚀']]);
  expect(document.querySelector('[role=dialog]')).toBeNull();
  await open();
  expect(load).toHaveBeenCalledTimes(1);
});

it.each([
  ['日本語の名前', 'ギョウザ', '🥟'],
  ['ひらがなと前後の空白', ' ぎょうざ ', '🥟'],
  ['ふだんの言い方', 'ぴえん', '🥺'],
  ['英語の名前', 'dumpling', '🥟'],
  ['大文字', 'ROCKET', '🚀'],
  ['空白で区切った英語の名前', 'steam locomotive', '🚂'],
  ['_ で区切った英語の名前', 'steam_locomotive', '🚂'],
])('%s（%s）で探して選べる', async (_kind, text, emoji) => {
  await show();
  await open();
  await type(text);
  expect(shown()[0]).toBe(emoji);
  expect(selectedTab()).toBeUndefined();
  await act(async () => document.querySelector<HTMLElement>('[role=dialog] li button')?.click());
  expect(onChange.mock.calls).toEqual([[emoji]]);
});

it.each([
  ['一覧にない国旗', '🇯🇵', ['🇯🇵']],
  ['肌の色を変えた絵文字', '👍🏽', ['👍🏽']],
  ['つないだ絵文字', '👩🏽‍💻', ['👩🏽‍💻']],
  ['囲み数字', '1️⃣', ['1️⃣']],
  ['絵の印のない記号', '❤', ['❤️']],
  ['絵の印が余分な絵文字', '⭐\uFE0F', ['⭐']],
  ['文に混ざった、重なりのあるいくつかの絵文字', '旅行🇯🇵 と🍣🇯🇵！', ['🇯🇵', '🍣']],
])('%s（%s）を検索欄に入れると、その絵文字だけを候補に出して選べる', async (_kind, text, emoji) => {
  await show();
  await open();
  await type(text);
  expect(shown()).toEqual(emoji);
  expect(status()).toBe(`候補が ${emoji.length} 件あります`);
  await act(async () => document.querySelector<HTMLElement>('[role=dialog] li button')?.click());
  expect(onChange.mock.calls).toEqual([[emoji[0]]]);
});

it('入れた絵文字にも、画面の言語の名前を付ける', async () => {
  await show();
  await open();
  await type('🇯🇵👍🏽');
  expect(find('旗: 日本')).toBeDefined();
  expect(find('サムズアップ: 中間の肌色')).toBeDefined();
});

it('分類を選ぶと、その分類の絵文字だけを並べる。探している途中なら、打った文字を消して分類に戻る', async () => {
  await show();
  await open();
  await press('食べ物');
  expect(shown()).toContain('🥟');
  expect(shown()).not.toContain('🚀');
  await type('ロケット');
  expect(shown()[0]).toBe('🚀');
  await press('食べ物');
  expect(field().value).toBe('');
  expect(shown()).toContain('🥟');
  await type('ロケット');
  await type('');
  expect(selectedTab()).toBe('食べ物');
  expect(shown()).toContain('🥟');
});

it('一致する絵文字がなければ知らせる。空白だけなら探さない', async () => {
  await show();
  await open();
  await type('zzzz');
  expect(shown()).toEqual([]);
  expect(status()).toBe('一致する絵文字は見つかりませんでした');
  await type('  ');
  expect(shown()).toContain('🚀');
});

it('一致する数を知らせ、多すぎれば近い順に 100 件までにする', async () => {
  await show();
  await open();
  await type('ぎょうざ');
  expect(status()).toBe('候補が 1 件あります');
  await type('a');
  expect(shown()).toHaveLength(100);
  expect(status()).toBe('先頭の 100 件を表示しています');
});

it('言葉を打ち直すと、送った並びを先頭に戻す', async () => {
  await show();
  await open();
  await type('a');
  const list = () => document.querySelector('[role=dialog] section');
  const first = list();
  if (first === null) throw new Error('結果の並びがない');
  first.scrollTop = 200;
  await type('an');
  expect(shown().length).toBeGreaterThan(0);
  expect(list()?.scrollTop).toBe(0);
});

it('分類の切り替えの絵は、名前に数えさせない。並びの同じ絵文字と、押すボタンを見分けられるようにする', async () => {
  await show();
  await open();
  const icons = [...document.querySelectorAll('[role=tab]')].map((tab) => tab.firstElementChild);
  expect(icons.every((icon) => icon?.getAttribute('aria-hidden') === 'true')).toBe(true);
});

it('表が届く前に打った文字は、届いたら探す。待つ間も「おすすめ」は選べる', async () => {
  let arrive = (_: EmojiEntry[]) => {};
  load.mockReturnValue(
    new Promise((resolve) => {
      arrive = resolve;
    }),
  );
  await show();
  await open();
  expect(shown()).toContain('🚀');
  await type('ぎょうざ');
  expect(shown()).toEqual([]);
  expect(status()).toBe('読み込み中…');
  await act(async () => arrive(table.ja));
  expect(shown()).toEqual(['🥟']);
});

it('表を読めなければ知らせ、「おすすめ」は選べるままにする。再試行で読み直し、フォーカスを失わない', async () => {
  load.mockRejectedValueOnce(new Error('読めない'));
  await show();
  await open();
  expect(shown()).toContain('🚀');
  expect(alert()).toBeUndefined();
  await press('食べ物');
  expect(alert()).toBe('絵文字を読み込めませんでした。通信状況を確認してください。');
  await press('再試行');
  expect(alert()).toBeUndefined();
  expect(shown()).toContain('🥟');
  expect(document.activeElement?.closest('[role=dialog]')).not.toBeNull();
});

it('表を読めなかったあと、開き直しても読み直す', async () => {
  load.mockRejectedValueOnce(new Error('読めない'));
  await show();
  await open();
  await press('🚀');
  await open();
  await type('ぎょうざ');
  expect(shown()).toEqual(['🥟']);
});

it('絵文字のボタンに、画面の言語の名前を付ける', async () => {
  load.mockResolvedValue(table.en);
  await show({ locale: 'en' });
  await press('Choose an emoji');
  await type('ぎょうざ');
  expect(find('dumpling')?.title).toBe('dumpling');
});

it('いまの絵文字に印を付け、「外す」で外す', async () => {
  await show({ emoji: '🥟' });
  await open();
  const pressed = () =>
    [...document.querySelectorAll('[aria-pressed=true]')].map((el) => el.textContent);
  expect(pressed()).toEqual([]);
  await press('食べ物');
  expect(pressed()).toEqual(['🥟']);
  await press('外す');
  expect(onChange.mock.calls).toEqual([[null]]);
});

it('絵文字の並びは Tab で 1 回だけ止まる', async () => {
  await show();
  await open();
  await press('人');
  const stops = [...document.querySelectorAll<HTMLElement>('[role=dialog] li button')].filter(
    (el) => el.tabIndex === 0,
  );
  expect(stops).toHaveLength(1);
});

it('探す欄の Enter は外のフォームに送らない。日本語の変換を確定する Enter には触らない', async () => {
  await show();
  await open();
  await type('ぎょうざ');
  const enter = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      ...init,
    });
    field().dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(enter({})).toBe(true);
  expect(enter({ isComposing: true })).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  expect(shown()).toEqual(['🥟']);
});
