// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { setLeftEditors } from '../lib/left-editors';
import { CornerAlert } from './corner-alert';
import { CornerNotices } from './corner-notices';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/' }));

/** jsdom は大きさを測らないので、知らせ 1 つの高さをこの値にし、大きさが変わったことはテストが知らせる */
const NOTICE_HEIGHT = 60;
let resized = () => {};

let root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private watched: Element[] = [];
      constructor(callback: (entries: { target: Element }[]) => void) {
        resized = () => callback(this.watched.map((target) => ({ target })));
      }
      observe(el: Element) {
        this.watched.push(el);
      }
      disconnect() {
        this.watched = [];
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.querySelectorAll('[role=alert], [role=status]').length * NOTICE_HEIGHT;
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => setLeftEditors([]));
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const show = (failure?: string, onDismiss = () => {}) =>
  act(async () =>
    root.render(
      <WithMessages>
        <CornerNotices />
        {failure && <CornerAlert onDismiss={onDismiss}>{failure}</CornerAlert>}
      </WithMessages>,
    ),
  );
/** 画面の下に空ける高さ */
const reserved = () => document.documentElement.style.getPropertyValue('--corner-height');

it('残した原稿の知らせが出ている間は、画面の下にその高さを空け、下のボタンを隠さない', async () => {
  await show();
  resized();
  expect(reserved()).toBe('0px');
  await act(async () => setLeftEditors([{ id: 'n-1', title: '手順書' }]));
  resized();
  expect(reserved()).toBe('60px');
  await act(async () => setLeftEditors([]));
  resized();
  expect(reserved()).toBe('0px');
});

it('できなかったわけを残した原稿の知らせの上に並べ、下のボタンを隠さないよう両方の高さを空ける', async () => {
  await act(async () => setLeftEditors([{ id: 'n-1', title: '手順書' }]));
  await show();
  const dismiss = vi.fn();
  await show('ピン留めできませんでした', dismiss);
  resized();
  const alerts = [...document.querySelectorAll('[role=alert]')];
  expect(alerts.map((alert) => alert.textContent)).toEqual([
    'ピン留めできませんでした',
    '「手順書」に保存できていない変更や添付があります。編集画面を開く',
  ]);
  // 1 つの入れ物だけを画面に固定し、知らせは中で縦に並ぶ
  expect(new Set(alerts.map((alert) => alert.closest('.fixed'))).size).toBe(1);
  expect(alerts.some((alert) => alert.matches('.fixed'))).toBe(false);
  expect(reserved()).toBe('120px');

  // リンクがクリックを親に伝えなくても、リンクを開く操作と一緒に上の知らせを消す
  const link = document.querySelector('a');
  const open = vi.fn((event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  });
  link?.addEventListener('click', open);
  link?.click();
  expect(open).toHaveBeenCalledOnce();
  expect(dismiss).toHaveBeenCalledOnce();
  await show();
  resized();
  expect(reserved()).toBe('60px');
});

it.each([
  [
    'マウスの中央のボタンを押す',
    () => document.dispatchEvent(new MouseEvent('auxclick', { button: 1 })),
  ],
  ['キーを打つ', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))],
  ['ブラウザーで戻る', () => window.dispatchEvent(new PopStateEvent('popstate'))],
] as const)('%sと、できなかったわけが消える', async (_, press) => {
  await show();
  const dismiss = vi.fn();
  await show('ピン留めできませんでした', dismiss);
  resized();
  expect(reserved()).toBe('60px');
  press();
  expect(dismiss).toHaveBeenCalledOnce();
});
