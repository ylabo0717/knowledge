import { describe, expect, it } from 'vitest';
import type { NoteDraft } from './api';
import { transition } from './autosave';
import { isCoEditor, lookedEvent, openedAutosave } from './co-editing';

const HANAKO = { id: 'u-hanako', handle: 'hanako', displayName: '花子', disabled: false };
/** 太郎のノートの下書き。花子が共同編集者 */
const draft = (editing: NoteDraft['editing']): NoteDraft => ({
  trashScope: 'a'.repeat(64),
  createdByType: 'human',
  id: 'n1',
  title: '題',
  tags: [],
  emoji: null,
  aiGenerated: false,
  markdown: '本文',
  visibility: 'public',
  version: 1,
  publishedRevision: null,
  readers: [],
  coEditors: [HANAKO],
  editing,
  hasUnpublishedChanges: true,
  hasUnpublishedAgentEdits: false,
  relationIds: [],
  relationsChanged: false,
  lastEditedByType: 'human',
  acceptsComments: true,
  secrets: { findings: [], complete: true },
  updatedAt: '2026-12-25T10:00:00+09:00',
});
const byHanako = draft({
  generation: 3,
  editor: HANAKO,
  startedAt: '2026-12-25T10:00:00+09:00',
  lastEditedAt: null,
});

describe('共同編集者と交代で書くとき', () => {
  it('ほかの人が編集している下書きを読んだら待ち、だれも編集していないか自分なら合わせる', () => {
    const { note } = openedAutosave(draft(null), 'u-taro');
    expect(lookedEvent(note, byHanako, 'u-taro')).toEqual({
      type: 'beingEdited',
      since: note,
      current: byHanako,
    });
    expect(lookedEvent(note, byHanako, HANAKO.id).type).toBe('shownAgain');
    expect(lookedEvent(note, draft(null), 'u-taro').type).toBe('shownAgain');
  });

  it('ほかの人が編集しているノートを開いたら、書けない状態で始める', () => {
    expect(openedAutosave(byHanako, 'u-taro').status.kind).toBe('beingEdited');
    expect(openedAutosave(byHanako, HANAKO.id).status.kind).toBe('idle');
    expect(openedAutosave(draft(null), 'u-taro').status.kind).toBe('idle');
  });

  it('読んでいる間に保存していれば、読んだ下書きで置き換えない', () => {
    const read = openedAutosave(draft(null), 'u-taro');
    const saved = { ...read, note: { ...read.note } };
    expect(transition(saved, lookedEvent(read.note, byHanako, 'u-taro')).state).toBe(saved);
  });

  it('共同編集者か持ち主かを見分ける', () => {
    expect(isCoEditor(byHanako, HANAKO.id)).toBe(true);
    expect(isCoEditor(byHanako, 'u-taro')).toBe(false);
  });
});
