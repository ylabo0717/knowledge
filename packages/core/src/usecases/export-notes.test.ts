import { describe, expect, it } from 'vitest';
import type { AuditEntry } from '../domain/audit.js';
import type { PublicNote, Viewer } from '../domain/note.js';
import { EXPORT_PAGE_SIZE, exportPublicNotes } from './export-notes.js';

const at = new Date('2026-12-23T10:00:00+09:00');

const alice: Viewer = { kind: 'session', userId: 'u-alice', role: 'member' };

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
  it.each([
    ['ない', 0],
    ['1 ページに足りない', 3],
    ['ちょうど 1 ページ', EXPORT_PAGE_SIZE],
    ['何ページもある', EXPORT_PAGE_SIZE * 2 + 1],
  ])('公開ノートが%sとき、すべてを番号の順に 1 回ずつ返す', async (_, count) => {
    const { deps, stored } = setup(count);
    const exported: PublicNote[] = [];
    for await (const note of await exportPublicNotes(deps, alice)) exported.push(note);
    expect(exported).toEqual(stored);
  });

  it('返す前に、だれが書き出したかを監査ログに残す。残せなければ返さない', async () => {
    const { deps, audits, reads } = setup(1);
    await exportPublicNotes(deps, alice);
    expect(audits).toEqual([
      { actorId: 'u-alice', action: 'notes.exported', targetId: null, detail: null, at },
    ]);
    const add = () => Promise.reject(new Error('DB が止まっている'));
    await expect(exportPublicNotes({ ...deps, auditLogs: { add } }, alice)).rejects.toThrow();
    expect(reads).toEqual([]);
  });

  it('続きのページは、前のページを受け取り終えてから読む', async () => {
    const { deps, reads } = setup(EXPORT_PAGE_SIZE + 1);
    const exported = await exportPublicNotes(deps, alice);
    expect(reads).toEqual([]);
    for (let i = 0; i < EXPORT_PAGE_SIZE; i++) await exported.next();
    expect(reads).toEqual([0]);
    expect((await exported.next()).value).toMatchObject({ number: (EXPORT_PAGE_SIZE + 1) * 2 });
    expect(reads).toEqual([0, EXPORT_PAGE_SIZE * 2]);
  });
});
