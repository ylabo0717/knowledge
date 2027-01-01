// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { NoteDraft } from '../../lib/api';

const router = vi.hoisted(() => ({ bfcacheId: 'a', refresh: () => {}, replace: () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/notes/n1/edit',
}));
const notes = vi.hoisted(() => ({
  getDraft: vi.fn(),
  getDraftRelations: vi.fn(),
  changeDraftRelations: vi.fn(),
  listHiddenRelations: async () => ({ relations: [] }),
}));
vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  browserApi: { notes, recordUsage: async () => {}, preview: async () => ({ html: '' }) },
}));

import { WithMessages } from '../../i18n/testing';
import { note } from '../../lib/testing/autosave-scenario';
import { NoteEditor } from './note-editor';

const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);

/** 編集画面を出して確かめ、片付ける */
async function withEditor(server: NoteDraft, check: () => Promise<void>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom にはない
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  Element.prototype.checkVisibility ??= () => false;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <WithMessages>
        <NoteEditor note={server} fileMaxMib={100} editorMode="source" userId="me" />
      </WithMessages>,
    ),
  );
  try {
    await check();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}

it('本文で文を選んでから関係を付けると、選んだ文を、このノートの根拠に入れる', async () => {
  const server = note(2, '前の文。選んだ文。後ろの文。');
  notes.getDraft.mockImplementation(async () => server);
  await withEditor(server, async () => {
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor') as never);
    await act(async () => view?.dispatch({ selection: { anchor: 4, head: 9 } }));
    await act(async () => button('ほかのノートとの関係')?.click());
    await act(async () => button('関係を付ける')?.click());
    expect(
      [...document.querySelectorAll('textarea')].filter(({ value }) => value === '選んだ文。'),
    ).toHaveLength(1);
  });
});

it('編集画面で関係を外すと、その関係と見ていたバージョンを送り、書いた本文を残して件数を減らす', async () => {
  let server: NoteDraft = {
    ...note(2, '書いた本文'),
    relationIds: ['r1', 'r2'],
    relationsChanged: true,
  };
  const answer = () => {
    const { markdown: _, ...draft } = server;
    const relations = server.relationIds.map((id) => ({
      id,
      kind: 'supplements',
      condition: null,
      note: null,
      source: { heading: null, evidence: '根拠', found: true },
      target: null,
    }));
    return { ...draft, relations };
  };
  notes.getDraft.mockImplementation(async () => server);
  notes.getDraftRelations.mockImplementation(async () => answer());
  notes.changeDraftRelations.mockImplementation(async () => {
    server = { ...server, version: 3, relationIds: ['r2'] };
    return answer();
  });
  await withEditor(server, async () => {
    await act(async () => button('ほかのノートとの関係（2 件）')?.click());
    await act(async () => button('外す')?.click());
    expect(notes.changeDraftRelations.mock.calls.map(([input]) => input)).toEqual([
      { params: { id: 'n1' }, headers: { 'if-match': '"2"' }, body: { remove: ['r1'] } },
    ]);
    expect(button('ほかのノートとの関係（1 件）')).toBeDefined();
    expect(document.querySelector('.cm-content')?.textContent).toBe('書いた本文');
  });
});
