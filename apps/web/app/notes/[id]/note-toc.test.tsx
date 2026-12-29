// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { TocItem } from '../../../lib/toc';

vi.mock('./reading-view', () => ({ ReadingSettingsButton: () => null }));

import { NoteToc } from './note-toc';

const book = {
  id: 'b-1',
  title: '運用の本',
  emoji: null,
  notes: [{ id: 'n-1', number: 87, title: '手順', status: 'normal' as const }],
  headings: [],
  index: 0,
};
const items: TocItem[] = [
  { level: 0, text: '準備', anchor: 'a' },
  { level: 0, text: '実行', anchor: 'b' },
];

let root: Root;
/** 見えているかを見張っている要素に、上へ読み過ぎたことを伝える */
let scrollPast = () => {};
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly seen: (entries: object[]) => void) {}
      observe() {
        scrollPast = () =>
          this.seen([{ isIntersecting: false, boundingClientRect: { bottom: -1 } }]);
      }
      disconnect() {}
    },
  );
  // jsdom にはない。広い画面の目次は隠れていることにする
  Object.assign(HTMLElement.prototype, { checkVisibility: () => false });
  scrollPast = () => {};
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const show = (toc: TocItem[]) =>
  act(async () =>
    root.render(
      <WithMessages>
        <NoteToc items={toc} book={book} />
      </WithMessages>,
    ),
  );
const floating = () => document.querySelector('button');

it('本から開いたノートに、開いている間に節が増えても、読み過ぎたら「目次」のボタンを出し、節がなくなれば消す', async () => {
  await show([]);
  expect(floating()).toBeNull();
  await show(items);
  await act(async () => scrollPast());
  expect(floating()?.textContent).toContain('目次');
  await show([]);
  expect(floating()).toBeNull();
});

it('目次のない記事でも、本文のあとに書いた人を一度だけ出す', async () => {
  await act(async () =>
    root.render(
      <WithMessages>
        <NoteToc items={[]} book={null} author={<section>書いた人</section>}>
          <p>本文</p>
        </NoteToc>
      </WithMessages>,
    ),
  );
  expect(document.body.textContent).toBe('本文書いた人');
});
