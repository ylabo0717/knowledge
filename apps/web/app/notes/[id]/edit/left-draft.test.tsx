// @vitest-environment jsdom
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';
import { initialAutosave } from '../../../../lib/autosave';
import { type EditorSession, editorSession } from '../../../../lib/editor-session';
import { leftEditors } from '../../../../lib/left-editors';
import { settlePendingSaves } from '../../../../lib/pending-saves';
import { writerSignedIn } from '../../../../lib/signed-in';

const { router, redirect } = vi.hoisted(() => ({
  router: { replace: vi.fn(), refresh: vi.fn() },
  redirect: vi.fn((path: string): never => {
    throw new Error(`${path} へ移る`);
  }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => router, redirect }));

import { LeftDraft } from './left-draft';

let notes = 0;
let id: string;
let session: EditorSession;
let root: Root;

/** ほかの画面でゴミ箱へ移されたノートを書いて離れた。保存は 404 で断られる */
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  router.replace.mockReset();
  router.refresh.mockReset();
  redirect.mockClear();
  id = `n-${++notes}`;
  session = editorSession(
    initialAutosave({
      trashScope: 'a'.repeat(64),
      createdByType: 'human',
      id,
      version: 1,
      visibility: 'private',
      publishedRevision: null,
      readers: [],
      coEditors: [],
      hasUnpublishedChanges: true,
      hasUnpublishedAgentEdits: false,
      relationIds: [],
      relationsChanged: false,
      acceptsComments: true,
      secrets: { findings: [], complete: true },
      updatedAt: '2026-12-24T10:00:00+09:00',
      title: '手順書',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '一',
    }),
    async () => ({ type: 'failed', message: 'ノートが見つかりません', unknown: false }),
    'u',
  );
  const leave = session.show();
  session.fire({ type: 'edited', draft: { ...session.state.draft, markdown: '一二' } });
  await act(async () => leave());
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  await act(async () => session.discard());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
/** 残した原稿の画面。shown が false なら、ほかのページへ移って隠れている */
const open = async (note: string, shown = true, userId = 'u') =>
  act(async () =>
    root.render(
      <WithMessages>
        <Activity mode={shown ? 'visible' : 'hidden'}>
          <LeftDraft userId={userId} id={note} />
        </Activity>
      </WithMessages>,
    ),
  );
const press = (name: string) =>
  act(async () => {
    const button = [...document.querySelectorAll('button')].findLast((b) => b.textContent === name);
    if (button === undefined) throw new Error(`「${name}」のボタンがない`);
    button.click();
  });

it('残した原稿がなければ、読む画面へ移す（下書きを読めないほかの人と同じ）', async () => {
  await expect(open('n-other')).rejects.toThrow('/notes/n-other へ移る');
});

it('残した原稿があれば、ノートがないことを知らせ、原稿を写せる', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  expect(leftEditors()).toEqual([{ id, title: '手順書' }]);
  await open(id);
  expect(redirect).not.toHaveBeenCalled();
  expect(document.querySelector('h1')?.textContent).toContain('手順書');
  // 同じことを知らせる右下の知らせは、この画面では出さない
  expect(leftEditors()).toEqual([]);
  await press('手元の原稿をコピー');
  expect(writeText).toHaveBeenCalledWith('手順書\n\n一二');
});

it('ほかの人に替わったら、残した原稿の題とコピー操作も隠す', async () => {
  await open(id);
  expect(document.body.textContent).toContain('手順書');
  await act(async () => writerSignedIn('v', true));
  expect(document.body.textContent).not.toContain('手順書');
  expect(document.body.textContent).not.toContain('手元の原稿をコピー');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('原稿を隠しました');
  await act(async () => writerSignedIn('u', true));
  expect(document.body.textContent).toContain('手順書');
});

it('確かめてから破棄すると、知らせもログアウトの断りも消え、自分のノートへ移る', async () => {
  await act(async () => session.setAttachments({ uploading: 0, failed: 1 }));
  await open(id);
  await press('原稿を破棄');
  expect(router.replace).not.toHaveBeenCalled();
  await press('破棄する');
  expect(router.replace).toHaveBeenCalledExactlyOnceWith('/me/notes');
  await act(async () => root.render(null));
  expect(leftEditors()).toEqual([]);
  expect(await settlePendingSaves()).toBe(true);
});

it('案内どおりゴミ箱へ移って元に戻し、「戻る」で来たら、画面を読み直す（元に戻したノートなら、続きを書く画面が出る）', async () => {
  await open(id);
  expect(router.refresh).not.toHaveBeenCalled();
  await open(id, false);
  await open(id);
  expect(router.refresh).toHaveBeenCalledOnce();
});

it('ほかのタブで別の人がログインして描き直したら、前の人の原稿を見せずに読む画面へ移す', async () => {
  await open(id);
  expect(document.body.textContent).toContain('手順書');
  await expect(open(id, true, 'other')).rejects.toThrow(`/notes/${id} へ移る`);
  expect(document.body.textContent).not.toContain('手順書');
});
