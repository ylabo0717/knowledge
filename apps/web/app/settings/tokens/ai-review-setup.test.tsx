// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

// ZIP の中身は lib/ai-review-kit.test.ts で確かめる（jsdom の Blob は、ZIP を作る道具が読めない）
const made = vi.hoisted(() => vi.fn(async (..._: unknown[]) => new Blob()));
vi.mock('../../../lib/ai-review-kit', () => ({ aiReviewKit: made }));

import { until } from '../../../lib/testing/until';
import { AiReviewSetup } from './ai-review-setup';

let root: Root;
/** 保存したファイルの名前 */
let saved: string[];
beforeEach(async () => {
  saved = [];
  // jsdom にはない
  URL.createObjectURL = () => 'blob:kit';
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <WithMessages>
        <AiReviewSetup />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('連携プログラムを用意できなければ保存せずに知らせ、もう一度押すと、このサイトにつながるものを保存する', async () => {
  const press = () => act(async () => document.querySelector('button')?.click());
  const alert = () => document.querySelector('[role="alert"]');
  made.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await press();
  await until(() => expect(alert()?.textContent).toContain('用意できませんでした'));
  expect(saved).toEqual([]);
  await press();
  await until(() => expect(saved).toEqual(['knowledge-ai-review.zip']));
  expect(made).toHaveBeenLastCalledWith(location.origin, 'ja');
  expect(alert()).toBeNull();
});

it('編集画面の失敗の知らせが指す所に、見出しがある', () => {
  expect(document.querySelector('#ai-review')?.textContent).toBe(
    '編集画面から AI にレビューを依頼する',
  );
});
