import { describe, expect, it } from 'vitest';
import { commentThreads, isReplyTarget, type LiveComment, type StoredComment } from './comment.js';
import type { NoteOwner, Viewer } from './note.js';

const at = (minute: number) =>
  new Date(`2026-11-28T10:${String(minute).padStart(2, '0')}:00+09:00`);
const alice: NoteOwner = { id: 'u-alice', handle: 'alice', displayName: 'アリス', disabled: false };
const bob: NoteOwner = { id: 'u-bob', handle: 'bob', displayName: 'ボブ', disabled: false };
const viewer: Viewer = { kind: 'session', userId: alice.id, role: 'member' };

const stored = (id: string, over: Partial<StoredComment> = {}): StoredComment => ({
  id,
  noteId: 'n-1',
  parentId: null,
  author: alice,
  authorType: 'human',
  body: `本文 ${id}`,
  html: `<p>本文 ${id}</p>`,
  mentionedUserIds: [],
  quote: null,
  createdAt: at(0),
  version: 0,
  editedAt: null,
  deletedAt: null,
  ...over,
});

/** 読む人に見せる形。自分（alice）のものだけ編集できる */
const live = (c: StoredComment, likes = { count: 0, liked: false }): LiveComment => ({
  id: c.id,
  deleted: false,
  parentId: c.parentId,
  author: c.author,
  authorType: c.authorType,
  body: c.body,
  html: c.html,
  quote: c.quote,
  createdAt: c.createdAt,
  version: c.version,
  editedAt: c.editedAt,
  likes,
  permissions: { edit: c.author.id === alice.id },
});

const deleted = (c: StoredComment): StoredComment => ({
  ...c,
  body: '',
  html: '',
  deletedAt: at(30),
});

describe('commentThreads', () => {
  it('返信でないコメントを並びのまま返し、返信を返信先の replies に並びのまま入れる', () => {
    const first = stored('c-1', { author: bob, editedAt: at(5) });
    const second = stored('c-2', { createdAt: at(1), authorType: 'agent' });
    const r1 = stored('r-1', { parentId: first.id, createdAt: at(2) });
    const r2 = stored('r-2', { parentId: first.id, createdAt: at(3), author: bob });

    expect(commentThreads([first, second, r1, r2], viewer, new Map())).toEqual([
      { ...live(first), replies: [live(r1), live(r2)] },
      { ...live(second), replies: [] },
    ]);
  });

  it('コメントと返信に、それぞれのいいねの数と自分が付けたかを添える。いいねのないものは 0', () => {
    const top = stored('c-1');
    const reply = stored('r-1', { parentId: top.id });
    const plain = stored('c-2');
    const likes = new Map([
      [top.id, { count: 2, liked: true }],
      [reply.id, { count: 1, liked: false }],
    ]);
    expect(commentThreads([top, reply, plain], viewer, likes)).toEqual([
      {
        ...live(top, { count: 2, liked: true }),
        replies: [live(reply, { count: 1, liked: false })],
      },
      { ...live(plain), replies: [] },
    ]);
  });

  it('削除したコメントは、削除していない返信があれば本文と書いた人のない印で残し、なければ返さない。削除した返信は返さない', () => {
    const kept = deleted(stored('c-kept'));
    const gone = deleted(stored('c-gone', { createdAt: at(1) }));
    const reply = stored('r-1', { parentId: kept.id, createdAt: at(2) });
    const deletedReplies = [kept.id, gone.id].map((parentId, i) =>
      deleted(stored(`r-deleted-${i}`, { parentId, createdAt: at(3) })),
    );

    expect(commentThreads([kept, gone, reply, ...deletedReplies], viewer, new Map())).toEqual([
      { id: kept.id, deleted: true, createdAt: kept.createdAt, replies: [live(reply)] },
    ]);
  });

  it('コメントがなければ空', () => {
    expect(commentThreads([], viewer, new Map())).toEqual([]);
  });
});

describe('isReplyTarget', () => {
  it('同じノートの、削除していない返信でないコメントにだけ返信できる', () => {
    const top = stored('c-1');
    expect(isReplyTarget(top, 'n-1')).toBe(true);
    expect(isReplyTarget(null, 'n-1')).toBe(false);
    expect(isReplyTarget(top, 'n-other')).toBe(false);
    expect(isReplyTarget(stored('r-1', { parentId: top.id }), 'n-1')).toBe(false);
    expect(isReplyTarget(deleted(top), 'n-1')).toBe(false);
  });
});
