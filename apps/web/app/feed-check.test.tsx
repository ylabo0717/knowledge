// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';
import { confirmFeed } from '../lib/feed-check';
import { FeedCheck, FeedCheckBar } from './feed-check';

const t = wordsIn('FeedCheck');

let root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  confirmFeed(window.localStorage, 'u-1', 3);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <FeedCheck userId="u-1" seqs={[5, 4]} continued={false}>
          <FeedCheckBar />
        </FeedCheck>
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const press = () =>
  act(async () => {
    document.querySelector('button')?.focus();
    document.querySelector('button')?.click();
  });
const focused = () => document.activeElement?.textContent;

it('「ここまで確認」を押すと「取り消す」に、取り消すと「ここまで確認」に替わり、フォーカスはそのまま残る', async () => {
  await press();
  expect(focused()).toBe(t('undo'));
  await press();
  expect(focused()).toBe(t('confirm'));
});

it('ほかのタブでもう確認していて、押すとボタンが消えるときは、フォーカスを結果の文に移す', async () => {
  confirmFeed(window.localStorage, 'u-1', 9);
  await press();
  expect(document.querySelector('button')).toBeNull();
  expect(document.activeElement).toBe(document.querySelector('[role=status]'));
  expect(focused()).toBe(t('already'));
});

it('フィードに新しい項目がないときにも、すべての更新への入口がある', async () => {
  await press();
  await act(async () => root.render(null));
  await act(async () =>
    root.render(
      <WithMessages>
        <FeedCheck userId="u-1" seqs={[5, 4]} continued={false}>
          <FeedCheckBar />
        </FeedCheck>
      </WithMessages>,
    ),
  );
  expect(document.body.textContent).toContain('フィードに新しく載った項目はありません');
  expect(document.querySelector('a[href="/"]')?.textContent).toContain('小さな修正');
});
