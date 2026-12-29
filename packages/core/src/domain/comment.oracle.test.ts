import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { visibleQuote } from './comment.js';

const words = { exact: '旧単価', revision: 1 };
const context = { prefix: '前', suffix: '後' };
const choices = [false, true];
oracleProperty({
  id: 'visible-quote',
  owns: ['src/domain/comment.ts#visibleQuote'],
  law: {
    statement:
      '引用した版を読めない人に、選んだ文の前後や位置を返さない。取消線は選んだ文の一部として残す。',
    authority: 'GET /notes/{id}/comments の非公開版の前後の扱いと #352 Q03',
    limits: '版ごとの閲覧権限が確定した後。コメントが付いたノート自体は読める。',
  },
  histories: choices.flatMap((read) =>
    choices.flatMap((repeated) => choices.map((struck) => ({ read, repeated, struck }))),
  ),
  label: ({ read, repeated, struck }) =>
    [read ? '許可' : '非公開', repeated ? '同文' : '一つ', struck ? '取消' : '有効'].join('・'),
  model: ({ read, repeated, struck }) => ({
    ...words,
    ...(read ? context : { prefix: '', suffix: '' }),
    ...(read && repeated ? { start: 12 } : {}),
    ...(struck ? { strikes: [[0, 3]] } : {}),
  }),
  driver: ({ read, repeated, struck }, observe) => {
    let result: unknown;
    try {
      const quote = {
        ...words,
        ...context,
        ...(repeated ? { start: 12 } : {}),
        ...(struck ? { strikes: [[0, 3] as [number, number]] } : {}),
      };
      result = visibleQuote(quote, read);
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('応答', result);
  },
  check: (_, trace, expected) => differs('応答', '引用の範囲', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読めない版の位置を返す',
      history: { enumerated: '非公開・同文・取消' },
      law: '引用の範囲',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), start: 12 } })),
    },
  ],
});
