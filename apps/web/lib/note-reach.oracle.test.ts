import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import { noteReach } from './note-reach';

const COUNTS = [0, 1, 2, 1000] as const;

/** 1 人が 1 回以上読むので、回数は人数以上。今日初めて読んだ人は、読んだ人のうち */
const histories = COUNTS.flatMap((readers) =>
  COUNTS.filter((n) => n <= readers).flatMap((readersToday) =>
    (readers === 0 ? [0] : [readers, readers + 1, readers * 1000]).flatMap((views) =>
      COUNTS.map((aiReferences) => ({ readers, readersToday, views, aiReferences })),
    ),
  ),
);

/** 文に出ている数。桁区切りを外して読む。文でないものは、ありえない数にして見分ける */
const numbersIn = (text: unknown) =>
  typeof text === 'string'
    ? [...text.matchAll(/\d[\d,]*/g)].map(([n]) => Number(n.replaceAll(',', '')))
    : [-1];

oracleProperty({
  id: 'note-reach',
  owns: ['lib/note-reach.ts#noteReach', 'lib/note-reach.ts#readBy'],
  law: {
    statement:
      '読んだ人がいれば、人数を主な文に出し、だれかが読み返していれば読まれた回数も同じ文に出す。0 の数はどこにも出さず、すべて 0 なら何も出さない。',
    authority: '2026-12-30 の依頼「何人に、だけでなく閲覧回数（PV）も出したい」',
    limits: '人数・今日の人数・AI の参照は 0・1・2・1000、回数は人数と同じ・1 回多い・1000 倍。',
  },
  histories,
  label: (h) => `${h.readers}人 今日${h.readersToday} ${h.views}回 AI${h.aiReferences}`,
  model: ({ readers, readersToday, views, aiReferences }) => ({
    main: readers === 0 ? [] : views === readers ? [readers] : [readers, views],
    details: [readersToday, aiReferences].filter((n) => n > 0),
  }),
  driver: (numbers, observe) => {
    const reach = noteReach(numbers, wordsIn('NoteReach'));
    observe('空', reach === null);
    observe('文', {
      main: numbersIn(reach?.readers ?? ''),
      details: (reach?.details ?? []).flatMap(numbersIn),
    });
  },
  check: (_, trace, expected) => {
    const [empty, shown] = trace.map((o) => o.value);
    const nothing = expected.main.length + expected.details.length === 0;
    return (
      differs('文', '0 でない数だけを出す', shown, expected) ??
      differs('空', 'すべて 0 なら出さない', empty, nothing) ??
      pass
    );
  },
  calibrations: [
    {
      name: '読み返した回数を出さない',
      history: { enumerated: '1人 今日0 2回 AI0' },
      law: '0 でない数だけを出す',
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === '文' ? { ...o, value: { main: [1], details: [] } } : o)),
    },
    {
      name: '数がないのに枠だけを出す',
      history: { enumerated: '0人 今日0 0回 AI0' },
      law: 'すべて 0 なら出さない',
      corrupt: (trace) => trace.map((o) => (o.checkpoint === '空' ? { ...o, value: false } : o)),
    },
  ],
});
