import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { type AttachmentWriter, writerLookup, writersOf, writtenIn } from './attachment.js';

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
  owns: [
    'src/domain/attachment.ts#writersOf',
    'src/domain/attachment.ts#writerLookup',
    'src/domain/attachment.ts#writtenIn',
  ],
  law: {
    statement:
      'ファイルを書き入れた人は記録のとおりで、だれの記録もないファイルは持ち主とする。どの関数も、ファイルがいくつあっても、記録を読み直さない。',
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
    written: pairs.map(
      (pair) =>
        records.some((r) => r.attachmentId === pair.attachmentId && r.writerId === pair.writerId) ||
        (pair.writerId === 'owner' && !records.some((r) => r.attachmentId === pair.attachmentId)),
    ),
    rereads: false,
  }),
  driver: ({ records, ids }, observe) => {
    try {
      const { count, writers } = counted(records);
      const found = writersOf({ ownerId: 'owner', writers }, ids);
      const isRecorded = writerLookup(writers);
      const isWritten = writtenIn({ ownerId: 'owner', writers });
      const readsBefore = count.reads;
      observe('答え', {
        writers: found.map((w) => `${w.attachmentId} ${w.writerId}`),
        recorded: pairs.map(isRecorded),
        written: pairs.map(isWritten),
        rereads: count.reads > readsBefore || count.reads > records.length * 4,
      });
    } catch (error) {
      observe('答え', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('答え', '記録のとおりで、読み直さない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'ファイルごとに記録を読み直す',
      history: { enumerated: 'ab aowner bowner' },
      law: '記録のとおりで、読み直さない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), rereads: true } })),
    },
    {
      name: '記録のないファイルを落とす',
      history: { enumerated: 'a ' },
      law: '記録のとおりで、読み直さない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), writers: [] } })),
    },
  ],
});
