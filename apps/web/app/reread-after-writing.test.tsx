// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rememberWrite, takeWrites } from '../lib/own-writes';

const page = vi.hoisted(() => ({ path: '/', from: 'push', refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => page,
  usePathname: () => page.path,
}));
vi.mock('./new-note-link', () => ({ arrival: { current: () => page.from } }));

import { RereadAfterWriting } from './reread-after-writing';

let root: Root;
/** replace は、作ったノートの書く画面の URL を替えたとき */
const move = (how: 'push' | 'traverse' | 'replace', path: string) =>
  act(async () => {
    window.history.replaceState(null, '', path);
    // 置き換えは、来た操作に数えない（lib/new-note-focus.ts）
    if (how !== 'replace') page.from = how;
    page.path = path;
    root.render(<RereadAfterWriting />);
  });

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  takeWrites();
  page.refresh.mockReset();
  root = createRoot(document.createElement('div'));
  await move('push', '/notes/n-1/edit');
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('保存したあとに戻ったら、1 回だけ読み直す', async () => {
  rememberWrite(true);
  rememberWrite(true);
  expect(page.refresh).not.toHaveBeenCalled();
  await move('traverse', '/me/notes');
  expect(page.refresh).toHaveBeenCalledOnce();
  await move('traverse', '/');
  expect(page.refresh).toHaveBeenCalledOnce();
});

it('リンクで読む画面へ移ってから戻っても、読み直す', async () => {
  rememberWrite(true);
  await move('push', '/notes/n-1');
  expect(page.refresh).not.toHaveBeenCalled();
  await move('traverse', '/me/notes');
  expect(page.refresh).toHaveBeenCalledOnce();
});

it('離れたあとに保存が確定したら、そのとき読み直す', async () => {
  await move('traverse', '/me/notes');
  expect(page.refresh).not.toHaveBeenCalled();
  rememberWrite(false);
  expect(page.refresh).toHaveBeenCalledOnce();
});

it('何も書いていなければ、戻っても読み直さない', async () => {
  await move('traverse', '/me/notes');
  expect(page.refresh).not.toHaveBeenCalled();
});

it('一覧の隣の書く画面では読み直す。ほかの画面で書いたノートを、隣の一覧に出すため', async () => {
  rememberWrite(true);
  await move('traverse', '/me/notes/n-3');
  expect(page.refresh).toHaveBeenCalledOnce();
});

it('書く画面では読み直さず、そこから戻った画面で読み直す', async () => {
  await move('traverse', '/notes/new');
  rememberWrite(true);
  await move('replace', '/notes/n-2/edit');
  await move('push', '/notes/n-2');
  await move('traverse', '/notes/n-2/edit');
  // 離れたほかのノートの保存が、書いている間に確定した
  rememberWrite(false);
  expect(page.refresh).not.toHaveBeenCalled();
  await move('traverse', '/me/notes');
  expect(page.refresh).toHaveBeenCalledOnce();
});
