import type { NoteViewTotals, ViewChannel } from '@knowledge/core';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { MemoryNoteViewRepository } from './memory.js';

const DAYS = ['2026-12-29', '2026-12-30'] as const;
type Day = (typeof DAYS)[number];
type Person = 'A' | 'B';
/** 手: だれがどの日に画面かトークンで読むか、2 日分を集計するか */
type Move = { by: Person; day: Day; web: boolean } | 'rollup';

const READS: Move[] = (['A', 'B'] as const).flatMap((by) =>
  DAYS.flatMap((day) => [true, false].map((web) => ({ by, day, web }))),
);
const LENGTH = 4;

/** 名前を入れ替えただけの順番は同じ結果になるので、初めに読む人は A だけにする */
const sequences = (length: number): Move[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1).flatMap((s) =>
        [...READS, 'rollup' as const]
          .filter((m) => m === 'rollup' || m.by === 'A' || s.some((x) => x !== 'rollup'))
          .map((m) => [...s, m]),
      );

const labelOf = (move: Move) =>
  move === 'rollup' ? '集計' : `${move.by}${DAYS.indexOf(move.day) + 1}${move.web ? '画面' : 'AI'}`;

const none: NoteViewTotals = { readers: 0, readersToday: 0, views: 0, aiReferences: 0 };

oracleProperty({
  id: 'note-view-totals',
  owns: [
    'src/views/memory.ts#MemoryNoteViewRepository.record',
    'src/views/memory.ts#MemoryNoteViewRepository.rollup',
    'src/views/memory.ts#MemoryNoteViewRepository.noteTotals',
  ],
  law: {
    statement:
      '閲覧回数は、最後の集計までに画面で読んだ回数そのもの。同じ人が同じ日に読み返しても、別の日に読んでも 1 回ずつ増え、集計をくり返しても増えない。読んだ人の数は同じ人を 1 人と数え、トークンでの取得は回数にも人数にも入らない。',
    authority: '2026-12-30 の依頼「何人に、だけでなく閲覧回数（PV）も出したい」',
    limits: `2 人が 1 つのノートを 2 日のどちらかに読むか、2 日分を集計する、${LENGTH} 手までの順番。最後に必ず集計する。PostgreSQL の実装は共通テストで確かめる。`,
  },
  histories: sequences(LENGTH).map((moves) => [...moves, 'rollup' as const]),
  label: (moves) => moves.map(labelOf).join(' '),
  model: (moves) =>
    moves.flatMap((move, i) => {
      if (move !== 'rollup') return [];
      const reads = moves.slice(0, i).filter((m) => m !== 'rollup');
      const web = reads.filter((r) => r.web);
      const people = (rs: typeof reads) => new Set(rs.map((r) => r.by));
      const earlier = people(web.filter((r) => r.day === DAYS[0]));
      return [
        {
          readers: people(web).size,
          readersToday: [...people(web)].filter((p) => !earlier.has(p)).length,
          views: web.length,
          aiReferences: new Set(reads.filter((r) => !r.web).map((r) => r.by + r.day)).size,
        },
      ];
    }),
  driver: async (moves, observe) => {
    const views = new MemoryNoteViewRepository();
    for (const move of moves) {
      if (move === 'rollup') {
        const failure = await views
          .rollup([...DAYS], new Date('2026-12-30T12:00:00Z'))
          .then(() => null, String);
        const { totals } = await views.noteTotals(['n'], DAYS[1]);
        observe('数', failure ?? totals.get('n') ?? none);
        continue;
      }
      const channel: ViewChannel = move.web
        ? { channel: 'web' }
        : { channel: 'api', tokenId: `t-${move.by}` };
      await views.record({
        noteId: 'n',
        ownerId: 'owner',
        viewerId: move.by,
        day: move.day,
        ...channel,
      });
    }
  },
  check: (_, trace, expected) =>
    differs(
      '数',
      '読んだ回数と人数',
      trace.map((o) => o.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '同じ日に読み返しても 1 回と数える',
      history: { enumerated: 'A1画面 A1画面 A1画面 A1画面 集計' },
      law: '読んだ回数と人数',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as NoteViewTotals), views: 1 } })),
    },
  ],
});
