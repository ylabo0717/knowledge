import { describe, expect, it } from 'vitest';
import type { Note, SessionViewer, Viewer } from '../domain/note.js';
import type { NoteView } from '../domain/view.js';
import type { NoteRepository, NoteViewRepository } from '../ports/index.js';
import { memorySiteSettings } from './memory-site-settings.js';
import { recordNoteRead, recordView } from './views.js';

/** UTC ではまだ 28 日だが、日本時間では 29 日の 0 時 30 分 */
const now = new Date('2026-11-28T15:30:00Z');

const note = (id: string, over: Partial<Note> = {}): Note => ({
  readerIds: [],
  coEditorIds: [],
  id,
  owner: { id: 'u-owner', handle: 'owner', displayName: '持ち主', disabled: false },
  published: true,
  title: `題 ${id}`,
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: now,
  updatedAt: now,
  firstPublishedAt: now,
  body: '本文',
  renderedHtml: '<p>本文</p>',
  headings: [],
  revision: 1,
  deletedAt: null,
  acceptsComments: true,
  successorId: null,
  ...over,
});

const reader: SessionViewer = { kind: 'session', userId: 'u-reader', role: 'member' };
const owner: SessionViewer = { kind: 'session', userId: 'u-owner', role: 'member' };
const admin: SessionViewer = { kind: 'session', userId: 'u-admin', role: 'admin' };
const agent: Viewer = { kind: 'token', userId: 'u-reader', tokenId: 't-1', scopes: ['notes:read'] };
const ownerAgent: Viewer = {
  kind: 'token',
  userId: 'u-owner',
  tokenId: 't-2',
  scopes: ['notes:read'],
};

/** notes にあるノートを読み、記録した閲覧を覚えておく依存 */
function setup(notes: Note[]) {
  const recorded: NoteView[] = [];
  const read: Parameters<NoteViewRepository['markRead']>[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('この操作では使わない');
  };
  const noteRepository: NoteRepository = {
    create: unused,
    findById: async (id) => notes.find((n) => n.id === id) ?? null,
    findDraft: unused,
    findDraftHead: unused,
    list: unused,
    findSummaries: unused,
    findOwnedIds: unused,
    findLinkPreviews: unused,
    findRevisionNumbers: unused,
    hasSharedNotes: unused,
    listOwnDraftsAfter: unused,
    listPublicAfter: unused,
    findPublishedBodies: unused,
    countTags: unused,
    latestPublicLink: unused,
    listIds: unused,
    listAuthors: unused,
    resolveLinks: unused,
    listBacklinks: unused,
    listOutgoingLinks: unused,
    listRelations: unused,
    listMentions: unused,
    findPublishedByTitles: unused,
    countBacklinks: unused,
    listPublished: unused,
    countHumanRevisionsByDay: unused,
    listRevisions: unused,
    findRevision: unused,
    sharedPublishedRevisions: unused,
    isPublishedRevision: unused,
    usedAttachmentIds: unused,
    listAttachmentWriters: unused,
    listWriters: unused,
    isAttachmentListedFor: unused,
    listTokenWrites: unused,
    update: unused,
    listOpenSessions: unused,
    closeSession: unused,
    publish: unused,
    changeAccess: unused,
    transferPreview: unused,
    transferNotes: unused,
    listTrash: unused,
    draftBodyStarts: unused,
    listDrafts: unused,
    listTaskNotes: unused,
    listOwnRestricted: unused,
    countOwn: unused,
    setPinned: unused,
    setRelationHidden: unused,
    setAcceptsComments: unused,
    findSuccessorStep: unused,
    setStatus: unused,
    purgeTrashed: unused,
    purgeTrashedNote: unused,
    listChanges: unused,
    latestChangeSeq: unused,
    latestChangeSeqs: unused,
  };
  const views: NoteViewRepository = {
    record: async (view) => {
      recorded.push(view);
    },
    markRead: async (...mark) => {
      read.push(mark);
    },
    markAllRead: unused,
    undoReadAll: unused,
    readNoteIds: unused,
    openedNoteIds: unused,
    deleteBefore: unused,
    removeAll: unused,
    changeOwner: unused,
    rollup: unused,
    ownerDailyTotals: unused,
    noteTotals: unused,
    periodTotals: unused,
    listReadNotes: unused,
  };
  return {
    deps: {
      notes: noteRepository,
      views,
      siteSettings: memorySiteSettings(),
      clock: { now: () => now },
    },
    recorded,
    read,
  };
}

describe('recordView', () => {
  it('他人の公開ノートを画面で読んだことを、持ち主・日本時間の日・画面の経路とともに記録する', async () => {
    const s = setup([note('n-1')]);
    expect(await recordView(s.deps, reader, 'n-1')).toEqual({ kind: 'ok' });
    expect(s.recorded).toEqual([
      {
        noteId: 'n-1',
        ownerId: 'u-owner',
        viewerId: 'u-reader',
        day: '2026-11-29',
        channel: 'web',
      },
    ]);
  });

  it('時間帯を変えたら、その時間帯の日で記録する', async () => {
    const s = setup([note('n-1')]);
    const siteSettings = memorySiteSettings('America/New_York');
    await recordView({ ...s.deps, siteSettings }, reader, 'n-1');
    expect(s.recorded).toMatchObject([{ day: '2026-11-28' }]);
  });

  it('自分のノートは記録しないが、読めるので ok', async () => {
    const s = setup([note('n-1'), note('n-private', { visibility: 'private' })]);
    expect(await recordView(s.deps, owner, 'n-1')).toEqual({ kind: 'ok' });
    expect(await recordView(s.deps, owner, 'n-private')).toEqual({ kind: 'ok' });
    expect(s.recorded).toEqual([]);
  });

  it('読めないノート（ない、他人の非公開ノート。管理者でも）は not_found で、記録しない', async () => {
    const s = setup([note('n-private', { visibility: 'private' })]);
    expect(await recordView(s.deps, reader, 'n-gone')).toEqual({ kind: 'not_found' });
    expect(await recordView(s.deps, reader, 'n-private')).toEqual({ kind: 'not_found' });
    expect(await recordView(s.deps, admin, 'n-private')).toEqual({ kind: 'not_found' });
    expect(s.recorded).toEqual([]);
  });
});

describe('recordView の既読', () => {
  it('他人の公開ノートを画面で読むと、いまの日時で既読にする', async () => {
    const s = setup([note('n-1')]);
    await recordView(s.deps, reader, 'n-1');
    expect(s.read).toEqual([['u-reader', 'n-1']]);
  });

  it('「指定した人だけ」のノートは、閲覧には数えないが、選ばれた人の既読にする', async () => {
    const s = setup([note('n-1', { visibility: 'restricted', readerIds: ['u-reader'] })]);
    expect(await recordView(s.deps, reader, 'n-1')).toEqual({ kind: 'ok' });
    expect(s.recorded).toEqual([]);
    expect(s.read).toEqual([['u-reader', 'n-1']]);
  });

  it('自分のノートも、閲覧には数えないが既読にする', async () => {
    const s = setup([note('n-1')]);
    await recordView(s.deps, owner, 'n-1');
    expect(s.recorded).toEqual([]);
    expect(s.read).toEqual([['u-owner', 'n-1']]);
  });

  it('読めないノートは既読にしない', async () => {
    const s = setup([note('n-private', { visibility: 'private' })]);
    await recordView(s.deps, reader, 'n-private');
    await recordView(s.deps, reader, 'n-gone');
    expect(s.read).toEqual([]);
  });
});

describe('recordNoteRead', () => {
  it('トークンでの取得を、入口（REST は api、MCP は mcp）を経路にし、使ったトークンとともに記録する', async () => {
    const s = setup([]);
    await recordNoteRead(s.deps, agent, note('n-1'), 'api');
    await recordNoteRead(s.deps, agent, note('n-2'), 'mcp');
    expect(s.recorded).toEqual([
      {
        noteId: 'n-1',
        ownerId: 'u-owner',
        viewerId: 'u-reader',
        day: '2026-11-29',
        channel: 'api',
        tokenId: 't-1',
      },
      {
        noteId: 'n-2',
        ownerId: 'u-owner',
        viewerId: 'u-reader',
        day: '2026-11-29',
        channel: 'mcp',
        tokenId: 't-1',
      },
    ]);
    // AI が取得しただけでは、本人が読んだことにならない
    expect(s.read).toEqual([]);
  });

  it('画面のログインでの取得は記録しない（画面は表示してから recordView で送る）', async () => {
    const s = setup([]);
    await recordNoteRead(s.deps, reader, note('n-1'), 'api');
    expect(s.recorded).toEqual([]);
  });

  it('持ち主のトークンでの取得は、公開ノートでも非公開ノートでも記録しない', async () => {
    const s = setup([]);
    await recordNoteRead(s.deps, ownerAgent, note('n-1'), 'api');
    await recordNoteRead(s.deps, ownerAgent, note('n-2', { visibility: 'private' }), 'mcp');
    expect(s.recorded).toEqual([]);
  });
});
