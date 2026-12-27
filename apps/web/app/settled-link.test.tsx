// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { registerPendingSave } from '../lib/pending-saves';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

import { SettledLink } from './settled-link';

let root: Root;
let unregister = () => {};
/** 書く画面の保存が済んだ（saved が false なら保存できなかった） */
let finish: (saved: boolean) => Promise<void>;
const onLeave = vi.fn();
const show = (destination?: (clickedAt: Date) => Promise<string>) =>
  act(async () =>
    root.render(
      <WithMessages>
        <SettledLink
          href="/notes/new"
          refusal="newNote"
          onLeave={onLeave}
          destination={destination}
        >
          書く
        </SettledLink>
      </WithMessages>,
    ),
  );
const press = () => act(async () => document.querySelector('a')?.click());
const move = (path: string) => act(async () => window.history.pushState(null, '', path));

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  push.mockReset();
  onLeave.mockReset();
  window.history.replaceState(null, '', '/notes/n-1/edit');
  unregister = registerPendingSave(
    () =>
      new Promise((resolve) => {
        finish = (saved) => act(async () => resolve(saved));
      }),
    () => 'n-1',
  );
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await show();
});
afterEach(async () => {
  vi.useRealTimers();
  unregister();
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('保存が済んでから移る', async () => {
  await press();
  expect(push).not.toHaveBeenCalled();
  await finish(true);
  expect(onLeave).toHaveBeenCalledWith('/notes/new');
  expect(push).toHaveBeenCalledWith('/notes/new');
});

it('待つ間にほかのページへ移っていたら、あとから飛ばさず、原稿も作り直さない', async () => {
  await press();
  await move('/');
  await finish(true);
  expect(onLeave).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
});

it('待つ間にほかのページへ移っていたら、開けなかったわけも出さない', async () => {
  await press();
  await move('/');
  await finish(false);
  expect(document.querySelector('[role=alert]')).toBeNull();
});

it('行き先を調べている間にほかのページへ移っても、飛ばさない', async () => {
  let found = (_: string) => {};
  await show(() => new Promise((resolve) => (found = resolve)));
  await press();
  await finish(true);
  await move('/');
  await act(async () => found('/notes/n-2/edit'));
  expect(push).not.toHaveBeenCalled();
});

it('保存待ちで日付が変わっても押した時刻で行き先を決める', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-21T14:59:59Z');
  await show(async (clickedAt) => `/notes/new?at=${clickedAt.toISOString()}`);
  await press();
  vi.setSystemTime('2026-12-21T15:00:00Z');
  await finish(true);
  expect(push).toHaveBeenCalledWith('/notes/new?at=2026-12-21T14:59:59.000Z');
});
