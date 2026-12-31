// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const trash = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ browserApi: { notes: { trash } } }));

import type { NoteDraft } from '../../../lib/api';
import { registerPendingSave } from '../../../lib/pending-saves';
import { rememberLeftTrash, showsTrashedNote } from '../../../lib/trashed-notes';
import { TrashButton } from './trash-button';

let root: Root;
let finish: () => Promise<void>;
/** ノートの画面。shown が false なら、ほかのページへ移って隠れている */
const page = (
  shown = true,
  visibility: NoteDraft['visibility'] = 'public',
  publishedRevision: number | null = null,
  readers: NoteDraft['readers'] = [],
  coEditors: NoteDraft['coEditors'] = [],
  savedNote = () => ({ id: 'n-1', version: 3 }),
) =>
  act(async () =>
    root.render(
      <WithMessages>
        <Activity mode={shown ? 'visible' : 'hidden'}>
          <TrashButton
            publishing={false}
            savedNote={savedNote}
            id="n-1"
            visibility={visibility}
            publishedRevision={publishedRevision}
            trashScope={'a'.repeat(64)}
            people={{ readers, coEditors }}
            onMovingChange={() => {}}
          />
        </Activity>
      </WithMessages>,
    ),
  );
const usable = () => document.querySelector('button')?.getAttribute('aria-disabled') !== 'true';
const press = () => act(async () => document.querySelector('button')?.click());

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  rememberLeftTrash('n-1');
  router.replace.mockReset();
  router.refresh.mockReset();
  trash.mockReset().mockReturnValue(
    new Promise((resolve) => {
      finish = () => act(async () => resolve(undefined));
    }),
  );
  window.history.replaceState(null, '', '/notes/n-1');
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await page();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const reader = { id: 'u', handle: 'rei', displayName: '玲', disabled: false };
const disabled = { ...reader, disabled: true };
it.each([
  ['public', null, [], [], false],
  ['public', null, [], [reader], true],
  ['public', null, [], [disabled], false],
  ['public', 1, [], [], true],
  ['private', 1, [], [], false],
  ['restricted', 1, [], [], false],
  ['restricted', 1, [disabled], [], false],
  ['restricted', 1, [reader], [], true],
  ['restricted', 1, [], [reader], true],
] as const)(
  'ゴミ箱への移動前に読者への影響を示すか %j 版 %j 読者 %j 共同編集者 %j',
  async (visibility, revision, readers, editors, expected) => {
    await page(true, visibility, revision, [...readers], [...editors]);
    expect(document.body.textContent?.includes('ブックマーク')).toBe(expected);
    expect(trash).not.toHaveBeenCalled();
  },
);

it('移せなければ、ゴミ箱へ移したノートとして覚えない', async () => {
  trash.mockRejectedValue(new Error('offline'));
  await press();
  expect(document.querySelector('[role=alert]')).not.toBeNull();
  expect(showsTrashedNote('/notes/n-1')).toBe(false);
});

it('書いた内容を保存できなければ、移さずに知らせる（移すと、保存していない入力が消える）', async () => {
  onTestFinished(
    registerPendingSave(
      async () => false,
      () => 'n-1',
    ),
  );
  await press();
  expect(trash).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('保存できていない');
  expect(usable()).toBe(true);
});

it('移し終えたら、「戻る」で移したノートに戻らないよう履歴を置き換えて、ゴミ箱の画面へ移る', async () => {
  await press();
  expect(router.replace).not.toHaveBeenCalled();
  await finish();
  expect(router.replace).toHaveBeenCalledExactlyOnceWith('/trash');
  // 「戻る」で前の一覧に来たときに、移したノートを残さない
  expect(router.refresh).toHaveBeenCalledOnce();
});

it('移し終える前にほかのページへ移っていたら飛ばさず、その画面を読み直し、「戻る」でノートの画面に来たらゴミ箱へ移すよう覚える', async () => {
  await press();
  window.history.pushState(null, '', '/notes/n-2/edit');
  await page(false);
  await finish();
  expect(router.replace).not.toHaveBeenCalled();
  expect(router.refresh).toHaveBeenCalledOnce();
  expect(showsTrashedNote('/notes/n-1/edit')).toBe(true);
  // ゴミ箱から元に戻して「戻る」で来たら、また使える
  await page();
  expect(usable()).toBe(true);
});

it('ほかのページを読み込んでいる間に移し終えたら、まだ見えているこの画面は使えないままにし、離れて「戻る」で来たら使えるようにする', async () => {
  await press();
  const link = document.body.appendChild(document.createElement('a'));
  link.href = '/notes/n-2';
  link.addEventListener('click', (event) => event.preventDefault());
  link.click();
  await finish();
  expect(router.replace).not.toHaveBeenCalled();
  expect(usable()).toBe(false);
  await page(false);
  await page();
  expect(usable()).toBe(true);
});

it('移し終える前に、リンクで離れて「戻る」で帰ってきたら、移し終えたところでゴミ箱の画面へ移る', async () => {
  await press();
  const link = document.body.appendChild(document.createElement('a'));
  link.href = '/notes/n-2';
  link.addEventListener('click', (event) => event.preventDefault());
  link.click();
  await page(false);
  await page();
  await finish();
  expect(router.replace).toHaveBeenCalledExactlyOnceWith('/trash');
});

it('直前の入力を保存してから、そのバージョンと確認した公開版を送る', async () => {
  let version = 3;
  await page(true, 'public', 2, [], [], () => ({ id: 'n-1', version }));
  onTestFinished(
    registerPendingSave(
      async () => {
        version++;
        return true;
      },
      () => 'n-1',
    ),
  );
  await press();
  expect(trash).toHaveBeenCalledExactlyOnceWith({
    params: { id: 'n-1' },
    headers: { 'if-match': `"4:2:${'a'.repeat(64)}"` },
  });
  await finish();
});

it('別の画面で更新されたら、移さずに再読み込みを案内する', async () => {
  trash.mockRejectedValue(new ORPCError('CONFLICT', { defined: true, status: 409 }));
  await press();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('再読み込み');
  expect(router.replace).not.toHaveBeenCalled();
  expect(showsTrashedNote('/notes/n-1')).toBe(false);
});

it('保存後の版が別の原稿なら、どちらも移さない', async () => {
  await page(true, 'public', 2, [], [], () => ({ id: 'n-2', version: 4 }));
  await press();
  expect(trash).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('再読み込み');
  expect(usable()).toBe(true);
});
