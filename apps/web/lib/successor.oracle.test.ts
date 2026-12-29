import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { successorRequest } from './successor';

const histories = ['a', 'b', 'c'].flatMap((id) =>
  ['a', 'b', 'c'].flatMap((target) => [null, 1, 2].map((revision) => ({ id, target, revision }))),
);

oracleProperty({
  id: 'successor-request',
  owns: ['lib/successor.ts#successorRequest'],
  law: {
    statement:
      'リンクを外すときは表示中の相手を、選ぶときは候補の相手と公開版を、元のノートのIDとともに送る。',
    authority: '#358 R10・R11',
    limits: '3件のIDと公開版1、2。候補の表示と応答はoutdated-notice.test.tsxで確かめる。',
  },
  histories,
  label: ({ id, target, revision }) => [id, target, revision].join('/'),
  model: ({ id, target, revision }) =>
    revision === null
      ? { id, successorId: null, expectedSuccessorId: target }
      : { id, successorId: target, successorRevision: revision },
  driver: ({ id, target, revision }, observe) => {
    let result: unknown;
    try {
      result = successorRequest(id, revision === null ? target : { id: target, revision });
    } catch (error) {
      result = { threw: String(error) };
    }
    observe('送信', result);
  },
  check: (_, trace, expected) =>
    differs('送信', '表示した案内先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '選んだ版が抜ける',
      history: { enumerated: 'a/b/1' },
      law: '表示した案内先',
      corrupt: () => [{ checkpoint: '送信', value: { id: 'a', successorId: 'b' } }],
    },
    {
      name: '外す相手が抜ける',
      history: { enumerated: 'a/b/' },
      law: '表示した案内先',
      corrupt: () => [{ checkpoint: '送信', value: { id: 'a', successorId: null } }],
    },
  ],
});
