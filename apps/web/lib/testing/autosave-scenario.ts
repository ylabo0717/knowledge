import type { NewRelation, NoteDraft } from '../api';
import {
  type AutosaveEvent,
  type AutosaveState,
  type Draft,
  initialAutosave,
  type SaveRequest,
  type statusLabel,
  type WaitingAttachments,
} from '../autosave';

// 操作ごとに約束した項目を選ぶ。配列は一部を抜き出さず、長さと順序も調べる。
type Fields<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: Fields<T[K]> }
    : T;

export interface Scenario {
  name: string;
  initial: AutosaveState;
  events: AutosaveEvent[];
  attachments?: WaitingAttachments;
  expected: {
    state?: Fields<AutosaveState>;
    save?: Fields<SaveRequest> | null;
    label?: ReturnType<typeof statusLabel>;
    confirmLeave?: boolean;
    removalFailed?: boolean;
    additionFailed?: boolean;
  };
}

/** 付ける関係 */
export const relation: NewRelation = {
  kind: 'supplements',
  source: { evidence: '文' },
  target: { noteId: 'n2', revision: 1, evidence: '相手' },
};

export const draft = (markdown: string): Draft => ({
  title: '題',
  markdown,
  tags: [],
  emoji: null,
  aiGenerated: false,
});

export const note = (version: number, markdown: string): NoteDraft => ({
  trashScope: 'a'.repeat(64),
  ...draft(markdown),
  createdByType: 'human',
  id: 'n1',
  visibility: 'public',
  version,
  publishedRevision: null,
  readers: [],
  coEditors: [],
  editing: null,
  hasUnpublishedChanges: true,
  hasUnpublishedAgentEdits: false,
  relationIds: [],
  relationsChanged: false,
  lastEditedByType: 'human',
  acceptsComments: true,
  secrets: { findings: [], complete: true },
  updatedAt: new Date(Date.UTC(2026, 0, 1, 0, version)).toISOString(),
});

export const start = initialAutosave(note(1, '元'));
