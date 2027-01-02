import { expect, it } from 'vitest';
import type { NoteRepository, TokenWrittenNote } from '../ports/index.js';
import { revertTokenWrites } from './token-writes.js';

it('トークンの書き込みの前の版が引き継ぎで移っていれば、ほかの版や空には戻さず、そのまま残す', async () => {
  const note: TokenWrittenNote = {
    id: 'n-1',
    number: 1,
    title: '題',
    updatedAt: new Date('2027-01-02T00:00:00Z'),
    createdByType: 'agent',
    editing: false,
    latestRevision: 2,
    revisionBefore: null,
    beforeMoved: true,
    restoredSince: false,
    draftAsBefore: false,
    publishedRevision: null,
    publishedAsBefore: false,
  };
  // 書き込みの操作は用意しないので、戻そうとすると落ちる
  const notes = { listTokenWrites: async () => [note] } as unknown as NoteRepository;
  const done = await revertTokenWrites(
    {
      notes,
      tokens: { findName: async () => 'agent' },
      ids: { newId: () => 'r-1' },
      clock: { now: () => new Date('2027-01-02T00:00:00Z') },
    },
    { kind: 'session', userId: 'u-1', role: 'member' },
    't-1',
    null,
  );
  expect(done).toMatchObject([{ id: 'n-1', action: 'keep' }]);
});
