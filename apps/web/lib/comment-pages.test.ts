import { expect, it } from 'vitest';
import type { CommentThread } from './api';
import { firstComments } from './comment-pages';

it('先頭のページにはカードを埋めて出し、続きがあるときだけ続きを読ませる', async () => {
  const comments = [{ id: 'c' }] as CommentThread[];
  const embedded = [{ id: 'c', html: 'カード' }] as unknown as CommentThread[];
  const read = (nextCursor: string | null) =>
    firstComments({ comments, nextCursor }, async (threads) => {
      expect(threads).toBe(comments);
      return embedded;
    });
  expect(await read('続き')).toEqual({ threads: embedded, continues: true });
  expect(await read(null)).toEqual({ threads: embedded, continues: false });
});
