import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { OPEN_TASKS_MAX, type Viewer } from '../domain/note.js';
import type { NoteRepository, TaskNote, TaskNoteQuery } from '../ports/index.js';
import { listOpenTasks, type NoteDeps, OPEN_TASKS_SCAN_LENGTH } from './notes.js';

const viewer: Viewer = { kind: 'session', role: 'member', userId: 'alice' };
const filler = 'あ'.repeat(OPEN_TASKS_SCAN_LENGTH);

/** ノートの本文と、そこから返るはずのタスクの数。タスクの文は、ノートの中の順番 */
const kinds = {
  短い: { body: '- [ ] 0', tasks: 1, more: false, long: false, template: false },
  コードだけ: { body: '```\n- [ ] 例\n```', tasks: 0, more: false, long: false, template: false },
  長い: { body: `- [ ] 0\n\n${filler}`, tasks: 1, more: false, long: true, template: false },
  長いコード: {
    body: `\`\`\`\n- [ ] 例\n${filler}\n\`\`\``,
    tasks: 0,
    more: false,
    long: true,
    template: false,
  },
  長いひな形: { body: `- [ ] 0\n\n${filler}`, tasks: 0, more: false, long: false, template: true },
  // 1 つでは届かず、ほかのノートのタスクと合わせて上限に届く
  上限の1つ手前: {
    body: Array.from({ length: OPEN_TASKS_MAX - 1 }, (_, i) => `- [ ] ${i}`).join('\n'),
    tasks: OPEN_TASKS_MAX - 1,
    more: false,
    long: false,
    template: false,
  },
  上限ちょうど: {
    body: Array.from({ length: OPEN_TASKS_MAX }, (_, i) => `- [ ] ${i}`).join('\n'),
    tasks: OPEN_TASKS_MAX,
    more: false,
    long: false,
    template: false,
  },
  上限超え: {
    body: Array.from({ length: OPEN_TASKS_MAX + 1 }, (_, i) => `- [ ] ${i}`).join('\n'),
    tasks: OPEN_TASKS_MAX,
    more: true,
    long: false,
    template: false,
  },
};
type Kind = keyof typeof kinds;
const names = Object.keys(kinds) as Kind[];
const sequences: Kind[][] = [
  [],
  ...names.map((a) => [a]),
  ...names.flatMap((a) => names.flatMap((b) => names.map((c) => [a, b, c]))),
];

oracleProperty({
  id: 'open-tasks-pages',
  owns: ['src/usecases/notes.ts#listOpenTasks', 'src/domain/note.ts#openTasksOf'],
  law: {
    statement:
      '続きを最後までたどると、済んでいないタスクのあるノートがどれも 1 度ずつ、更新の新しい順に出る。長いノートを読むか、読んだタスクの合計が上限に届いたら、その回はそこで終える。',
    authority:
      'OPEN_TASKS_MAX と OPEN_TASKS_SCAN_LENGTH と listOpenTasks のコメント、GET /me/tasks の説明',
    limits:
      'ノートの種類を混ぜるのは 3 件まで。続きを読む間に変わるノートと、秘密情報の検査は扱わない。',
  },
  histories: [
    ...sequences.flatMap((notes) => [1, 2, 3].map((limit) => ({ notes, limit }))),
    // DB から 1 度に読む数（5 件）より多いページ。長いノートと、出さないノートを、まとまりの境目の前後に置く
    ...(['短い', 'コードだけ', '長い', '上限の1つ手前', '上限超え'] as const).flatMap((kind) =>
      Array.from({ length: 8 }, (_, at) => at).flatMap((at) =>
        [4, 5, 6, 8, 12].map((limit) => ({
          notes: Array.from({ length: 8 }, (_, i): Kind => (i === at ? kind : '短い')),
          limit,
        })),
      ),
    ),
  ],
  label: ({ notes, limit }) => `${limit}件ずつ ${notes.join('・')}`,
  model: ({ notes, limit }) => {
    // 1 ページは、limit 件か、長いノートか、タスクの合計が上限に届いたノートの終わりまで。最後のノートで終えたら続きはない
    const pages: unknown[][] = [[]];
    let read = 0;
    let found = 0;
    for (const [i, kind] of notes.entries()) {
      const { tasks, more, long, template } = kinds[kind];
      if (tasks > 0) pages.at(-1)?.push([i, template ? 0 : tasks, more]);
      read++;
      found += tasks;
      if ((long || found >= OPEN_TASKS_MAX || read === limit) && i < notes.length - 1) {
        pages.push([]);
        read = 0;
        found = 0;
      }
    }
    return pages;
  },
  driver: async ({ notes, limit }, observe) => {
    // 新しい順。2 件ずつ同じ日時にして、ID でも並びが決まるようにする
    const drafts = notes.map(
      (kind, i) =>
        ({
          id: `n-${9 - i}`,
          owner: { id: 'alice' },
          title: '題',
          body: kinds[kind].body,
          tags: kinds[kind].template ? ['ひな形'] : [],
          updatedAt: new Date(100 - Math.floor(i / 2)),
        }) as TaskNote,
    );
    const repository = {
      listTaskNotes: async ({ after, limit }: TaskNoteQuery) => {
        const from =
          after === undefined
            ? 0
            : drafts.findIndex(
                (d) => d.id === after.id && d.updatedAt.getTime() === after.updatedAt.getTime(),
              ) + 1;
        const page = drafts.slice(from, from + limit);
        const last = page.at(-1);
        return {
          notes: page,
          next:
            last !== undefined && from + limit < drafts.length
              ? { id: last.id, updatedAt: last.updatedAt }
              : null,
        };
      },
    } as unknown as NoteRepository;
    const secrets: NoteDeps['secrets'] = { scan: async () => ({ findings: [], complete: true }) };
    const users: NoteDeps['users'] = { findActiveByHandles: async () => [] };
    try {
      const pages: unknown[] = [];
      let after: { id: string; updatedAt: Date } | undefined;
      // 続きが進まない誤りで終わらなくならないよう、ノートの数より 1 回多くまでにする
      for (let turn = 0; turn <= notes.length; turn++) {
        const page = await listOpenTasks({ notes: repository, secrets, users }, viewer, {
          exceptTag: 'ひな形',
          handlesIn: () => [],
          limit,
          after,
        });
        pages.push(
          page.items.map(({ note, tasks, moreTasks }) => [
            drafts.indexOf(note),
            // 本文の順に頭から並んでいれば数、抜けか入れ替わりがあれば文そのもの
            tasks?.every(({ text }, i) => text === String(i)) ? tasks.length : tasks,
            moreTasks,
          ]),
        );
        if (page.next === null) break;
        after = page.next;
      }
      observe('ページ', pages);
    } catch (error) {
      observe('ページ', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('ページ', '1 度ずつ出る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '長いノートの次を飛ばす',
      history: { enumerated: '3件ずつ 長い・短い・短い' },
      law: '1 度ずつ出る',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [[[0, 1, false]], [[2, 1, false]]] })),
    },
  ],
});
