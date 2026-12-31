import { ORPCError } from '@orpc/client';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteComment } from './api';
import { type CommentUpdate, commentSaver } from './comment-sender';

oracleProperty({
  id: 'comment-edit-retry',
  owns: ['lib/comment-sender.ts#commentSaver'],
  law: {
    statement:
      '保存の応答が届かず本文が同じでも、複数回編集されていれば追記の自動再送を止める。再確認後は最新の版で送る。',
    authority: 'Issue #484',
    limits: '編集日時は同じ。未着1回と追加保存1回、割り込みは2回まで。',
  },
  histories: [0, 1, 3].flatMap((start) =>
    [1, 2, 3].flatMap((count) => [false, true].map((same) => ({ start, count, same }))),
  ),
  label: ({ start, count, same }) => [start, count, same].join('/'),
  model: ({ start, count, same }) => [
    same && count === 1 ? 'saved' : 'conflicted',
    [start, start, start + count],
    'saved',
  ],
  driver: async ({ start, count, same }, observe) => {
    const requests: number[] = [];
    const comment = (version: number, body: string) =>
      ({ id: 'c', version, body, editedAt: '2026-12-21T00:00:00Z' }) as NoteComment;
    const update = (async ({ baseVersion, body }) => {
      requests.push(baseVersion);
      if (requests.length === 1) throw new Error('通信断');
      if (requests.length === 2)
        throw new ORPCError('CONFLICT', {
          defined: true,
          status: 409,
          data: { current: comment(start + count, same ? 'A' : '別画面') },
        });
      return comment(baseVersion + 1, body);
    }) as CommentUpdate;
    try {
      const save = commentSaver(update, comment(start, '初稿'), () => '通信断');
      await save('A');
      const retry = await save('A＋追記');
      const final = retry.kind === 'conflicted' ? await save('A＋追記') : retry;
      observe('保存', [retry.kind, requests, final.kind]);
    } catch (e) {
      observe('保存', String(e));
    }
  },
  check: (_, trace, expected) =>
    differs('保存', '再確認と送信した版', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '別画面が同じ本文に戻したのを自分の送信と取り違える',
      history: { enumerated: '0/2/true' },
      law: '再確認と送信した版',
      corrupt: () => [{ checkpoint: '保存', value: ['saved', [0, 0, 2], 'saved'] }],
    },
  ],
});
