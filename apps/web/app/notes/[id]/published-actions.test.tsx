// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
const notes = vi.hoisted(() => ({ get: vi.fn(), changeStatus: vi.fn() }));
const users = vi.hoisted(() => ({ get: vi.fn() }));
const me = vi.hoisted(() => ({ pickNotes: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { notes, users, me } }));

import { takeWrites } from '../../../lib/own-writes';
import { PublishedActions } from './published-actions';

let root: Root;
const show = (revision: number) =>
  act(async () =>
    root.render(
      <WithMessages>
        <PublishedActions id="n-1" revision={revision} />
      </WithMessages>,
    ),
  );
const marks = () =>
  [...document.querySelectorAll('button')].map((button) => [
    button.textContent,
    button.getAttribute('aria-pressed') === 'true',
  ]);
const lost = new TypeError('Failed to fetch');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  notes.get.mockReset().mockResolvedValue({ status: 'outdated', author: { handle: 'sato' } });
  users.get.mockReset().mockResolvedValue({ pickedNotes: [{ id: 'n-1' }] });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('いまの印を読んで出し、公開し直すと読み直す（公開と一緒に「情報が古い」をやめられる）', async () => {
  await show(1);
  expect(users.get).toHaveBeenCalledWith({ handle: 'sato' });
  expect(marks()).toEqual([
    ['まず読んでほしい', true],
    ['情報が古い', true],
  ]);
  notes.get.mockResolvedValue({ status: 'normal', author: { handle: 'sato' } });
  await show(2);
  expect(marks()).toEqual([
    ['まず読んでほしい', true],
    ['情報が古い', false],
  ]);
});

it('この画面で付けた「情報が古い」を公開と一緒にやめたら、付いたままにせず、離れて出る画面も合わせる', async () => {
  notes.get.mockResolvedValue({ status: 'normal', author: { handle: 'sato' } });
  await show(1);
  takeWrites();
  notes.changeStatus.mockImplementation(async ({ status }: { status: string }) => {
    notes.get.mockResolvedValue({ status, author: { handle: 'sato' } });
    return { status };
  });
  const outdated = [...document.querySelectorAll('button')].find(
    (b) => b.textContent === '情報が古い',
  );
  await act(async () => outdated?.click());
  expect(marks()).toContainEqual(['情報が古い', true]);
  expect(takeWrites()).toBe(true);
  notes.get.mockResolvedValue({ status: 'normal', author: { handle: 'sato' } });
  await show(2);
  expect(marks()).toContainEqual(['情報が古い', false]);
});

it('「まず読んでほしい」を外したら、読み直しを待たずに出し、離れて出る画面も合わせる', async () => {
  await show(1);
  takeWrites();
  me.pickNotes.mockReset().mockResolvedValue({ pickedNotes: [] });
  // 読み直しの応答は、まだ届かない
  notes.get.mockReturnValue(new Promise(() => {}));
  const pick = [...document.querySelectorAll('button')].find(
    (b) => b.textContent === 'まず読んでほしい',
  );
  await act(async () => pick?.click());
  expect(me.pickNotes).toHaveBeenCalledWith({ baseNoteIds: ['n-1'], noteIds: [] });
  expect(marks()).toEqual([
    ['まず読んでほしい', false],
    ['情報が古い', true],
  ]);
  expect(takeWrites()).toBe(true);
});

it('読めなければ、違う状態を見せないよう出さない', async () => {
  users.get.mockRejectedValue(lost);
  await show(1);
  expect(marks()).toEqual([['情報が古い', true]]);
  notes.get.mockRejectedValue(lost);
  await show(2);
  expect(marks()).toEqual([]);
});

it('公開し直して続けて読んだとき、前の版の遅い応答で戻さない', async () => {
  let answer = (_: unknown) => {};
  notes.get.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  await show(1);
  notes.get.mockResolvedValue({ status: 'normal', author: { handle: 'sato' } });
  await show(2);
  await act(async () => answer({ status: 'outdated', author: { handle: 'sato' } }));
  expect(marks()).toContainEqual(['情報が古い', false]);
});

const linked = (id: string) => ({
  status: 'outdated',
  author: { handle: 'sato' },
  successor: { id, title: id },
});
const conflict = async () => {
  notes.get.mockResolvedValueOnce(linked('before'));
  notes.changeStatus
    .mockReset()
    .mockRejectedValueOnce(
      new ORPCError('SUCCESSOR_CHANGED', { defined: true, status: 409, data: { reason: 'link' } }),
    )
    .mockResolvedValue({ status: 'normal', successor: null });
  await show(1);
};
const press = (name = '情報が古い') =>
  act(async () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === name)?.click(),
  );

it('解除が競合したら案内を読み直し、押し直したときだけ新しい相手を送る', async () => {
  notes.get.mockResolvedValue(linked('after'));
  await conflict();
  await press();
  expect(notes.changeStatus).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role=alert]')?.textContent).toContain('リンク先が変わった');
  expect(document.querySelector('a[href="/notes/after"]')?.textContent).toBe('after');
  notes.get.mockResolvedValue({ status: 'normal', author: { handle: 'sato' } });
  await press();
  expect(notes.changeStatus.mock.calls.map(([r]) => r.expectedSuccessorId)).toEqual([
    'before',
    'after',
  ]);
  expect(marks()).toContainEqual(['情報が古い', false]);
});

it('解除の競合後に読み直せなくても、理由とボタンが残る', async () => {
  notes.get.mockRejectedValue(lost);
  await conflict();
  await press();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('リンク先が変わった');
  expect(marks()).toContainEqual(['情報が古い', true]);
  expect(document.querySelector('a')).toBeNull();
});
it('競合後の読み直し中に「まず読んでほしい」が確定しても、断られた案内は出さない', async () => {
  let resolve = (_: unknown) => {};
  const promise = new Promise((finish) => {
    resolve = finish;
  });
  notes.get.mockReturnValue(promise);
  me.pickNotes.mockReset().mockResolvedValue({ pickedNotes: [] });
  await conflict();
  await press();
  await press('まず読んでほしい');
  expect(marks()).toContainEqual(['まず読んでほしい', false]);
  expect(document.querySelector('a')).toBeNull();
  await act(async () => resolve(linked('after')));
  expect(document.querySelector('a[href="/notes/after"]')?.textContent).toBe('after');
});
