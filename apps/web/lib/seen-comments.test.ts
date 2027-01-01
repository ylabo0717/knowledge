import { READ_COMMENTS_MAX } from '@knowledge/contract';
import { expect, it } from 'vitest';
import { createSeenComments } from './seen-comments';

it('1 回に送れる数を超えるコメントを見たら、上限ごとに分けてすべて送る', async () => {
  const sent: string[][] = [];
  let reached = () => {};
  const comments = createSeenComments(
    async (ids) => {
      sent.push(ids);
      return true;
    },
    (onReached) => {
      reached = onReached;
      return () => {};
    },
  );
  const ids = Array.from({ length: READ_COMMENTS_MAX + 1 }, (_, i) => `c-${i}`);
  comments.show(ids);
  reached();
  // 1 つ目が届いてから 2 つ目を送る
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(sent).toEqual([ids.slice(0, READ_COMMENTS_MAX), ids.slice(READ_COMMENTS_MAX)]);
});
