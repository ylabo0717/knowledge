import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { CommentThread } from './api';
import { allComments } from './comment-pages';

/** 返信の数ごとのコメントの並び（3 件まで、返信は 2 件まで） */
const lists = [0, 1, 2, 3].flatMap((n) =>
  Array.from({ length: 3 ** n }, (_, i) =>
    Array.from({ length: n }, (_, at) => Math.floor(i / 3 ** at) % 3),
  ),
);
const thread = (id: string, replies: string[]) =>
  ({ id, replies: replies.map((r) => ({ id: r })) }) as unknown as CommentThread;
const whole = (replies: number[]) =>
  replies.map((n, i) => ({
    id: `${i}`,
    replies: Array.from({ length: n }, (_, r) => `${i}-${r}`),
  }));

/** API の約束どおりに、返信も数えて size 件ずつに分ける。返信から始まるページは、返信先を先頭に入れる */
function pagesOf(replies: number[], size: number): CommentThread[][] {
  const items = whole(replies).flatMap((t) => [
    { top: t.id, reply: null },
    ...t.replies.map((reply) => ({ top: t.id, reply })),
  ]);
  const pages: CommentThread[][] = [];
  for (let from = 0; from === 0 || from < items.length; from += size) {
    const page = items.slice(from, from + size);
    pages.push(
      [...new Set(page.map((p) => p.top))].map((top) =>
        thread(
          top,
          page.flatMap((p) => (p.top === top && p.reply !== null ? [p.reply] : [])),
        ),
      ),
    );
  }
  return pages;
}

oracleProperty({
  id: 'all-comments',
  owns: ['lib/comment-pages.ts#allComments', 'lib/comment-pages.ts#append'],
  law: {
    statement:
      'どこでページが分かれても、続きまで読むと、どのコメントと返信も 1 度ずつ元の順に並ぶ。',
    authority:
      'GET /notes/{id}/comments の説明（返信の途中から続くページは返信先をもう一度入れる）',
    limits: 'コメント 3 件・返信 2 件ずつまで。読んでいる間に一覧は変わらない。',
  },
  histories: lists.flatMap((replies) => [1, 2, 3, 100].map((size) => ({ replies, size }))),
  label: ({ replies, size }) => `返信 ${replies.join('・')} を ${size} 件ずつ`,
  model: ({ replies }) => whole(replies),
  driver: async ({ replies, size }, observe) => {
    const pages = pagesOf(replies, size);
    let result: unknown;
    try {
      const threads = await allComments(async (cursor) => {
        const at = Number(cursor ?? 0);
        const comments = pages[at];
        if (comments === undefined) throw new Error(`ないページ ${cursor}`);
        const nextCursor = at + 1 < pages.length ? `${at + 1}` : null;
        return { comments, nextCursor, commentCount: 0, commentVersion: null };
      });
      result = threads.map((t) => ({ id: t.id, replies: t.replies.map((r) => r.id) }));
    } catch (error) {
      result = String(error);
    }
    observe('一覧', result);
  },
  check: (_, trace, expected) =>
    differs('一覧', '1 度ずつ元の順', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '続きのページの先頭に入れた返信先を、別のコメントとして並べる',
      history: { enumerated: '返信 1 を 1 件ずつ' },
      law: '1 度ずつ元の順',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: [
            { id: '0', replies: [] },
            { id: '0', replies: ['0-0'] },
          ],
        })),
    },
  ],
});
