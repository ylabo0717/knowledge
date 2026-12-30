import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { type AttachmentWriter, writerLookup, writersOf } from './attachment.js';

const FILES = ['a', 'b', 'c'];
const PEOPLE = ['owner', 'other'];
const pairs = FILES.flatMap((attachmentId) =>
  PEOPLE.map((writerId) => ({ attachmentId, writerId })),
);
/** 並びのすべての部分（順は保つ） */
const subsets = <T>(all: readonly T[]): T[][] =>
  all.reduce<T[][]>((sets, one) => sets.flatMap((set) => [set, [...set, one]]), [[]]);

/** attachmentId を読んだ回数を数える記録 */
function counted(records: readonly AttachmentWriter[]) {
  const count = { reads: 0 };
  const writers = records.map(({ attachmentId, writerId }) => ({
    writerId,
    get attachmentId() {
      count.reads++;
      return attachmentId;
    },
  }));
  return { count, writers };
}

oracleProperty({
  id: 'attachment-writers',
  owns: ['src/domain/attachment.ts#writersOf', 'src/domain/attachment.ts#writerLookup'],
  law: {
    statement:
      'ファイルを書き入れた人は記録のとおりで、だれの記録もないファイルは持ち主とする。ファイルがいくつあっても、記録は 1 度しか読まない。',
    authority: 'writersOf のコメント、CLAUDE.md の「計算の手間に上限があること」',
    limits: 'ファイル 3 つと 2 人。同じ人と同じファイルの記録の重なりは 1 組だけ調べる。',
  },
  histories: subsets(pairs)
    .concat([[...pairs, ...pairs.slice(0, 1)]])
    .flatMap((records) => subsets(FILES).map((ids) => ({ records, ids }))),
  label: ({ records, ids }) =>
    `${ids.join('')} ${records.map((r) => r.attachmentId + r.writerId).join(' ')}`,
  model: ({ records, ids }) => ({
    writers: ids.flatMap((id) => {
      const known = records.filter((r) => r.attachmentId === id).map((r) => `${id} ${r.writerId}`);
      return known.length > 0 ? known : [`${id} owner`];
    }),
    recorded: pairs.map((pair) =>
      records.some((r) => r.attachmentId === pair.attachmentId && r.writerId === pair.writerId),
    ),
    readsOnce: true,
  }),
  driver: ({ records, ids }, observe) => {
    try {
      const grouped = counted(records);
      const found = writersOf({ ownerId: 'owner', writers: grouped.writers }, ids);
      const groupedReads = grouped.count.reads;
      const looked = counted(records);
      const has = writerLookup(looked.writers);
      const recorded = pairs.map(has);
      observe('答え', {
        writers: found.map((w) => `${w.attachmentId} ${w.writerId}`),
        recorded,
        readsOnce: groupedReads === records.length && looked.count.reads === records.length,
      });
    } catch (error) {
      observe('答え', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('答え', '記録のとおりで、1 度しか読まない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'ファイルごとに記録を読み直す',
      history: { enumerated: 'ab aowner bowner' },
      law: '記録のとおりで、1 度しか読まない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), readsOnce: false } })),
    },
    {
      name: '記録のないファイルを落とす',
      history: { enumerated: 'a ' },
      law: '記録のとおりで、1 度しか読まない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), writers: [] } })),
    },
  ],
});
