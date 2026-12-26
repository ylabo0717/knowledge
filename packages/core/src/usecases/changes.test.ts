import { describe, expect, it } from 'vitest';
import type { NoteSummary, Viewer } from '../domain/note.js';
import type { NoteChange, NoteRepository } from '../ports/index.js';
import { listChanges } from './changes.js';

const at = new Date('2026-12-15T10:00:00+09:00');
const viewer: Viewer = { kind: 'token', userId: 'u-bob', tokenId: 't-1', scopes: ['notes:read'] };

const summary = (id: string, over: Partial<NoteSummary> = {}): NoteSummary => ({
  id,
  owner: { id: 'u-alice', handle: 'alice', displayName: '佐藤 アリス', disabled: false },
  published: true,
  title: `題 ${id}`,
  number: 1,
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
  ...over,
});

/** changes を変更履歴に、listed を viewer に並ぶノートにした偽物 */
function notesOf(changes: NoteChange[], listed: NoteSummary[]) {
  const asked: string[][] = [];
  const notes = {
    listChanges: async (after: number | null, limit: number) =>
      changes.filter((c) => after === null || c.seq > after).slice(0, limit),
    latestChangeSeq: async () => changes.at(-1)?.seq ?? 0,
    latestChangeSeqs: async (ids: string[]) =>
      new Map(changes.filter((c) => ids.includes(c.noteId)).map((c) => [c.noteId, c.seq])),
    findSummaries: async (ids: string[]) => {
      asked.push(ids);
      return listed.filter((n) => ids.includes(n.id));
    },
  } as Pick<
    NoteRepository,
    'listChanges' | 'latestChangeSeq' | 'latestChangeSeqs' | 'findSummaries'
  > as NoteRepository;
  return { notes, asked };
}

const change = (seq: number, noteId: string, kind: NoteChange['kind']): NoteChange => ({
  seq,
  noteId,
  kind,
  at,
});

describe('listChanges', () => {
  it('いま並ぶノートは、どの種類の変更でも upsert でいまの形を添える。並ばなくなったノートは remove', async () => {
    const a = summary('n-a');
    const { notes } = notesOf(
      [
        change(1, 'n-a', 'publish'),
        change(2, 'n-b', 'publish'),
        change(3, 'n-b', 'visibility'),
        change(4, 'n-c', 'delete'),
      ],
      [a],
    );
    expect(await listChanges({ notes }, viewer, null, 10)).toEqual({
      changes: [
        { noteId: 'n-a', at, type: 'upsert', note: a },
        // n-b は公開のときは返さず、公開範囲を変えたあとで並ばないので remove
        { noteId: 'n-b', at, type: 'remove' },
        { noteId: 'n-c', at, type: 'remove' },
      ],
      last: 4,
      hasMore: false,
    });
  });

  it('「この情報は古い」の切り替えは、いま並ぶノートなら upsert。並ばないノートのことは remove でも知らせない', async () => {
    const a = summary('n-a', { status: 'outdated' });
    const { notes } = notesOf(
      [
        change(1, 'n-a', 'status'),
        // ほかの人の非公開のノートと、持ち主だけに並ぶまだ公開していないノート
        change(2, 'n-hidden', 'status'),
        change(3, 'n-unpublished', 'status'),
      ],
      [a, summary('n-unpublished', { published: false })],
    );
    expect(await listChanges({ notes }, viewer, null, 10)).toEqual({
      changes: [{ noteId: 'n-a', at, type: 'upsert', note: a }],
      last: 3,
      hasMore: false,
    });
  });

  it('limit 件ずつ読み、last の後ろから続きを読める。読む行がなければ last は渡した位置のまま', async () => {
    const { notes, asked } = notesOf(
      [change(1, 'n-a', 'delete'), change(2, 'n-a', 'delete'), change(3, 'n-b', 'publish')],
      [summary('n-b')],
    );
    const first = await listChanges({ notes }, viewer, null, 2);
    expect(first?.changes.map((c) => c.noteId)).toEqual(['n-a', 'n-a']);
    expect(first).toMatchObject({ last: 2, hasMore: true });
    // 同じノートはまとめて 1 回だけ探す
    expect(asked[0]).toEqual(['n-a']);
    const second = await listChanges({ notes }, viewer, first?.last ?? null, 2);
    expect(second).toMatchObject({ last: 3, hasMore: false });
    expect(await listChanges({ notes }, viewer, 3, 2)).toEqual({
      changes: [],
      last: 3,
      hasMore: false,
    });
  });

  it('いま並ぶノートは、最後の変更だけを返す。読めなかったころの変更の回数と日時を知らせない', async () => {
    const a = summary('n-a');
    const { notes } = notesOf(
      [
        change(1, 'n-a', 'publish'),
        change(2, 'n-a', 'publish'),
        change(3, 'n-a', 'visibility'),
        change(4, 'n-b', 'publish'),
        change(5, 'n-a', 'status'),
      ],
      [a, summary('n-b')],
    );
    const all = await listChanges({ notes }, viewer, null, 10);
    expect(all?.changes.map((c) => c.noteId)).toEqual(['n-b', 'n-a']);
    // 最後の変更が次のページにあれば、このページでは何も返さず、位置だけを進める
    expect(await listChanges({ notes }, viewer, null, 3)).toEqual({
      changes: [],
      last: 3,
      hasMore: true,
    });
    expect((await listChanges({ notes }, viewer, 3, 3))?.changes.map((c) => c.noteId)).toEqual([
      'n-b',
      'n-a',
    ]);
  });

  it('変更を読んだあとに公開ノートになっても、読めなかったころの変更は返さない', async () => {
    const changes = [change(1, 'n-a', 'publish')];
    const { notes } = notesOf(changes, [summary('n-a')]);
    const { findSummaries } = notes;
    notes.findSummaries = async (ids, readableBy) => {
      changes.push(change(2, 'n-a', 'visibility'));
      return findSummaries(ids, readableBy);
    };
    expect(await listChanges({ notes }, viewer, null, 10)).toMatchObject({ changes: [], last: 1 });
  });

  it('並ばないノートの remove は、あとに知らせない変更があっても返す', async () => {
    const { notes } = notesOf([change(1, 'n-a', 'visibility'), change(2, 'n-a', 'publish')], []);
    expect((await listChanges({ notes }, viewer, null, 10))?.changes).toEqual([
      { noteId: 'n-a', at, type: 'remove' },
    ]);
  });

  it('並ぶがまだ公開していない自分のノートは、公開していないものとして扱う', async () => {
    const { notes } = notesOf(
      [change(1, 'n-a', 'visibility')],
      [summary('n-a', { published: false })],
    );
    expect((await listChanges({ notes }, viewer, null, 10))?.changes).toEqual([
      { noteId: 'n-a', at, type: 'remove' },
    ]);
  });

  it('いちばん新しい変更より先を渡されたら、続きがないとは答えずに null を返す（バックアップから戻して、連番が戻ったとき）', async () => {
    const { notes } = notesOf([change(1, 'n-a', 'publish')], [summary('n-a')]);
    expect(await listChanges({ notes }, viewer, 1, 10)).toEqual({
      changes: [],
      last: 1,
      hasMore: false,
    });
    expect(await listChanges({ notes }, viewer, 2, 10)).toBeNull();
    expect(await listChanges({ notes: notesOf([], []).notes }, viewer, 1, 10)).toBeNull();
  });
});
