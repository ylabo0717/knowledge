// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { registerPendingSave, settleOpenEditors, settlePendingSaves } from '../lib/pending-saves';
import { WaitingForSaves } from './waiting-for-saves';

let root: Root;
let unregister = () => {};
let finish: () => Promise<void>;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  unregister = registerPendingSave(
    () =>
      new Promise((resolve) => {
        finish = () => act(async () => resolve(true));
      }),
    () => 'n-1',
  );
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <WaitingForSaves />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  unregister();
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const notice = () => document.querySelector('[role=status]')?.textContent;
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

it.each([
  ['「書く」など', settleOpenEditors],
  ['ログアウトなど', settlePendingSaves],
])('%sを押して、保存や添付が済むのを待たせていれば知らせ、済んだら消す', async (_, settle) => {
  await act(async () => void settle());
  await pass(1000);
  expect(notice()).toBe('変更と添付を保存中…');
  await finish();
  expect(notice()).toBeUndefined();
});

it('すぐ済めば、ちらつかせない', async () => {
  await act(async () => void settleOpenEditors());
  await pass(100);
  expect(notice()).toBeUndefined();
  await finish();
  await pass(1000);
  expect(notice()).toBeUndefined();
});
