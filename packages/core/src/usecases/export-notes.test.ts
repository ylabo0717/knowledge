import { describe, expect, it } from 'vitest';
import type { AuditEntry } from '../domain/audit.js';
import type { NoteDraft, PublicNote, Viewer } from '../domain/note.js';
import { EXPORT_PAGE_SIZE, exportOwnNotes, exportPublicNotes } from './export-notes.js';

const at = new Date('2026-12-23T10:00:00+09:00');

const alice: Viewer = { kind: 'session', userId: 'u-alice', role: 'member' };

const admin: Viewer = { ...alice, role: 'admin' };
const token: Viewer = { kind: 'token', userId: alice.userId, tokenId: 't', scopes: ['notes:read'] };

const publicNote = (number: number): PublicNote => ({
  id: `n-${number}`,
  owner: { id: 'u-alice', handle: 'alice', displayName: '佐藤 アリス', disabled: false },
  published: true,
  title: `題 ${number}`,
  number,
  tags: [],
  emoji: null,
  aiGenerated: false,
  revision: 1,
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: at,
  updatedAt: at,
  body: `本文 ${number}`,
});

/** count 件の公開ノートがある偽物。読んだ続きの位置を reads に残す */
function setup(count: number) {
  // 番号は、消したノートの分だけ飛ぶ
  const stored = Array.from({ length: count }, (_, i) => publicNote((i + 1) * 2));
  const reads: number[] = [];
  const notes = {
    listPublicAfter: async (afterNumber: number, limit: number) => {
      reads.push(afterNumber);
      return stored.filter((note) => note.number > afterNumber).slice(0, limit);
    },
  };
  const audits: AuditEntry[] = [];
  const auditLogs = { add: async (entry: AuditEntry) => void audits.push(entry) };
  return { deps: { notes, auditLogs, clock: { now: () => at } }, stored, reads, audits };
}

describe('exportPublicNotes', () => {
  it('一般の利用者とトークンには公開ノートをまとめて渡さない', async () => {
    const { deps, audits, reads } = setup(1);
    for (const viewer of [alice, token]) expect(await exportPublicNotes(deps, viewer)).toBeNull();
    expect(audits).toEqual([]);
    expect(reads).toEqual([]);
  });

  it.each([
    ['ない', 0],
    ['1 ページに足りない', 3],
    ['ちょうど 1 ページ', EXPORT_PAGE_SIZE],
    ['何ページもある', EXPORT_PAGE_SIZE * 2 + 1],
  ])('公開ノートが%sとき、すべてを番号の順に 1 回ずつ返す', async (_, count) => {
    const { deps, stored } = setup(count);
    const exported: PublicNote[] = [];
    const stream = await exportPublicNotes(deps, admin);
    if (!stream) throw new Error('管理者が書き出せない');
    for await (const note of stream) exported.push(note);
    expect(exported).toEqual(stored);
  });

  it('返す前に、だれが書き出したかを監査ログに残す。残せなければ返さない', async () => {
    const { deps, audits, reads } = setup(1);
    await exportPublicNotes(deps, admin);
    expect(audits).toEqual([
      { actorId: 'u-alice', action: 'notes.exported', targetId: null, detail: null, at },
    ]);
    const add = () => Promise.reject(new Error('DB が止まっている'));
    await expect(exportPublicNotes({ ...deps, auditLogs: { add } }, admin)).rejects.toThrow();
    expect(reads).toEqual([]);
  });

  it('続きのページは、前のページを受け取り終えてから読む', async () => {
    const { deps, reads } = setup(EXPORT_PAGE_SIZE + 1);
    const exported = await exportPublicNotes(deps, admin);
    if (!exported) throw new Error('管理者が書き出せない');
    expect(reads).toEqual([]);
    for (let i = 0; i < EXPORT_PAGE_SIZE; i++) await exported.next();
    expect(reads).toEqual([0]);
    expect((await exported.next()).value).toMatchObject({ number: (EXPORT_PAGE_SIZE + 1) * 2 });
    expect(reads).toEqual([0, EXPORT_PAGE_SIZE * 2]);
  });
});

describe('exportOwnNotes', () => {
  function own(count: number) {
    const { deps, stored, audits } = setup(count);
    const drafts: NoteDraft[] = stored
      .map((note) => ({
        trashGeneration: 0,
        ...note,
        ownerId: alice.userId,
        readers: [],
        coEditors: [],
        editing: null,
        deletedAt: null,
        version: 2,
        publishedRevision: 1,
        hasUnpublishedChanges: true,
        hasUnpublishedAgentEdits: false,
        relationsChanged: false,
        pinned: false,
        acceptsComments: true,
        body: '最新の下書き',
        relations: [],
      }))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    const notes = {
      findSummaries: async (ids: string[]) => stored.filter((n) => ids.includes(n.id)),
      listOwnDraftsAfter: async (
        userId: string,
        after: string | null,
        limit: number,
        ids?: string[],
      ) =>
        drafts
          .filter(
            (n) => n.ownerId === userId && (!after || n.id > after) && (!ids || ids.includes(n.id)),
          )
          .slice(0, limit),
    };
    return { deps: { ...deps, notes }, audits, drafts, stored };
  }

  it('全件なら複数ページにまたがる下書きを一度ずつ返し、本人の書き出しとして記録する', async () => {
    const { deps, audits, drafts } = own(EXPORT_PAGE_SIZE + 1);
    const stream = await exportOwnNotes(deps, alice, 'all');
    if (!stream || stream === 'changed') throw new Error('本人が書き出せない');
    expect(audits).toEqual([
      { actorId: alice.userId, action: 'notes.exported', targetId: null, detail: 'own', at },
    ]);
    const notes = [];
    for await (const note of stream) notes.push(note);
    expect(notes).toEqual(drafts);
  });

  it('選んだノートだけを最新の下書きで返す', async () => {
    const { deps } = own(2);
    const stream = await exportOwnNotes(deps, alice, ['n-4']);
    if (!stream || stream === 'changed') throw new Error('本人が書き出せない');
    expect((await stream.next()).value).toMatchObject({ id: 'n-4', body: '最新の下書き' });
    expect((await stream.next()).done).toBe(true);
  });

  it('トークン、空の選択、存在しないノートや別の人のノートが混じる選択を断る', async () => {
    const { deps, stored, audits } = own(2);
    const other = stored.at(-1);
    if (!other) throw new Error('ノートがない');
    other.owner.id = 'other';
    expect(await exportOwnNotes(deps, token, 'all')).toBeNull();
    for (const ids of [[], ['n-2', 'gone'], ['n-2', 'n-4']]) {
      expect(await exportOwnNotes(deps, admin, ids)).toBeNull();
    }
    expect(audits).toEqual([]);
  });

  it('選んだノートが読み出す前にゴミ箱に移ったら、不完全なまま成功させない', async () => {
    const { deps, drafts } = own(1);
    const stream = await exportOwnNotes(deps, alice, ['n-2']);
    if (!stream || stream === 'changed') throw new Error('本人が書き出せない');
    drafts.pop();
    await expect(stream.next()).rejects.toThrow();
  });
});
