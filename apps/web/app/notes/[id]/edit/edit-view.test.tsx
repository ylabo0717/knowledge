// @vitest-environment jsdom
import { Activity, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { writerSignedIn } from '../../../../lib/signed-in';
import { rememberTrashed } from '../../../../lib/trashed-notes';

const refresh = vi.hoisted(() => vi.fn());
const draft = vi.hoisted(() => ({ coEditors: [] as { id: string }[] }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../../../../lib/api-server', () => ({
  serverApi: async () => ({ notes: { getDraft: () => draft }, me: { get: () => ({ id: 'u' }) } }),
  findForPage: async (_: string, found: unknown) => found,
  forPage: async (_: string, found: unknown) => found,
}));
vi.mock('../../../../lib/editor-mode', () => ({ editorModeOf: () => 'source' }));
vi.mock('../../editor-messages', () => ({
  EditorMessages: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../note-editor', () => ({ NoteEditor: () => null }));
vi.mock('../draft-links', () => ({
  DraftLinks: () => <p>下書きの題</p>,
  draftLinksForPage: () => null,
}));

import { editView } from './edit-view';

afterEach(() => vi.unstubAllGlobals());

it('開いている人が変わったら下書きのリンクを隠し、元の人が戻ったら表示する', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const { editor } = await editView('/notes/n-2/edit', 'n-2');
  await act(async () => root.render(editor));
  expect(container.textContent).toContain('下書きの題');
  await act(async () => writerSignedIn('v', true));
  expect(container.textContent).not.toContain('下書きの題');
  await act(async () => writerSignedIn('u', true));
  expect(container.textContent).toContain('下書きの題');
  await act(async () => root.unmount());
});

it('離れている間にゴミ箱へ移したノートの書く画面に「戻る」で来たら、読み直す', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const { editor } = await editView('/notes/n-1/edit', 'n-1');
  const show = (mode: 'visible' | 'hidden') =>
    act(async () => root.render(<Activity mode={mode}>{editor}</Activity>));
  await show('visible');
  await show('hidden');
  expect(refresh).not.toHaveBeenCalled();
  rememberTrashed('n-1');
  await show('visible');
  expect(refresh).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
