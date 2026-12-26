// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => {
  const router = { refresh };
  return { useRouter: () => router };
});

import { noteReads } from '../lib/read-notes';
import { RereadAfterReading } from './reread-after-reading';

let root: Root;
const read = (id: string) => noteReads.send(id, true, async () => true);
const show = (ids: string[]) => act(async () => root.render(<RereadAfterReading ids={ids} />));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  refresh.mockClear();
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('並べているノートを読んでいたら、いくつ読んでも 1 回だけ読み直す', async () => {
  await read('one');
  await read('two');
  await show(['one', 'two', 'kept']);
  expect(refresh).toHaveBeenCalledOnce();
  await show(['kept']);
  expect(refresh).toHaveBeenCalledOnce();
});

it('読み直しても同じ並びなら、読み直しを繰り返さない', async () => {
  await read('stuck');
  await show(['stuck']);
  await show(['stuck']);
  expect(refresh).toHaveBeenCalledOnce();
});

it('一覧に戻ったあとで既読になっても、そのとき読み直す', async () => {
  await show(['late', 'kept']);
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => void (await read('late')));
  expect(refresh).toHaveBeenCalledOnce();
});

it('並べていないノートを読んでも読み直さない。0 件でも同じ', async () => {
  await read('elsewhere');
  await show(['kept']);
  await act(async () => void (await read('elsewhere-later')));
  await show([]);
  expect(refresh).not.toHaveBeenCalled();
});

it('一覧を離れたら、もう読み直さない', async () => {
  await show(['left']);
  await act(async () => root.render(null));
  await read('left');
  expect(refresh).not.toHaveBeenCalled();
});
