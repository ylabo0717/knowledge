// @vitest-environment jsdom
import { Activity, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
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
vi.mock('../draft-links', () => ({ DraftLinks: () => null, draftLinksForPage: () => null }));

import { editView } from './edit-view';

afterEach(() => vi.unstubAllGlobals());

it('離れている間にゴミ箱へ移したノートの書く画面に「戻る」で来たら、読み直す', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const view = await editView('/notes/n-1/edit', 'n-1');
  const show = (mode: 'visible' | 'hidden') =>
    act(async () => root.render(<Activity mode={mode}>{view}</Activity>));
  await show('visible');
  await show('hidden');
  expect(refresh).not.toHaveBeenCalled();
  rememberTrashed('n-1');
  await show('visible');
  expect(refresh).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
