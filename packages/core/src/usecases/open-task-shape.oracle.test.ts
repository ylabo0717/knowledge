import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { openTasksOf, type Viewer } from '../domain/note.js';
import type { NoteRepository, TaskNote } from '../ports/index.js';
import { listOpenTasks, type NoteDeps } from './notes.js';

const viewer: Viewer = { kind: 'session', role: 'member', userId: 'u-alice' };
const note = {
  id: 'n-1',
  owner: { id: 'u-alice' },
  body: '段取り\n\n- [ ] 掃除',
  tags: [] as string[],
  updatedAt: new Date(0),
} as TaskNote;

/**
 * 一覧の 1 件が持つもの。担当の選び方は open-tasks-assignee.oracle.test.ts が調べる。
 * ファイルを分けるのは、変異検査が名前の順に検査を走らせ、1 か所に使える時間が決まっているため。場面の少ないこちらが先に走る
 */
oracleProperty({
  id: 'open-task-shape',
  owns: ['src/usecases/notes.ts#listOpenTasks'],
  law: {
    statement:
      '題があれば仮の見出しは付けず、空白だけの題なら本文の最初の行を付ける。本文に秘密情報が見つかれば、ノートだけを返し、本文から取った見出しとタスクは出さない。',
    authority: 'OpenTasksItem と showsBody のコメント',
    limits:
      '本文は 1 通り。見出しの選び方は note.test.ts、秘密情報の見つけ方は接続口のテストで確かめる。',
  },
  histories: ['題', '', ' '].flatMap((title) => [true, false].map((secret) => ({ title, secret }))),
  label: ({ title, secret }) => `題「${title}」${secret ? ' 秘密情報あり' : ''}`,
  model: ({ title, secret }) => [
    {
      note: note.id,
      provisionalTitle: secret || title === '題' ? null : '段取り',
      tasks: secret ? null : [{ line: 3, text: '掃除' }],
      moreTasks: false,
    },
  ],
  driver: async ({ title, secret }, observe) => {
    const notes = {
      listTaskNotes: async () => ({ notes: [{ ...note, title }], next: null }),
    } as Pick<NoteRepository, 'listTaskNotes'> as NoteRepository;
    const secrets: NoteDeps['secrets'] = {
      scan: async () => ({
        findings: secret ? [{ ruleId: 'key', description: '', line: 1, excerpt: '' }] : [],
        complete: true,
      }),
    };
    const users: NoteDeps['users'] = { findActiveByHandles: async () => [] };
    try {
      const { items } = await listOpenTasks({ notes, users, secrets }, viewer, {
        exceptTag: 'ひな形',
        handlesIn: () => [],
        limit: 5,
      });
      observe(
        '一覧',
        items.map((item) => ({ ...item, note: item.note?.id ?? null })),
      );
    } catch (error) {
      observe('一覧', String(error));
    }
  },
  check: (_, trace, expected) => differs('一覧', '1 件の中身', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '秘密情報があってもタスクを出す',
      history: { enumerated: '題「題」 秘密情報あり' },
      law: '1 件の中身',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [] })),
    },
  ],
});

oracleProperty({
  id: 'open-task-limit',
  owns: ['src/domain/note.ts#openTasksOf'],
  law: {
    statement:
      '済んでいないタスクを本文の順に上限まで返し、その先にもまだあるときだけ、続きがあると答える。',
    authority: 'openTasksOf のコメント',
    limits: 'タスクは 0〜3 件、上限は 1・2 件と、件数を決めないとき。',
  },
  histories: [0, 1, 2, 3].flatMap((count) =>
    [1, 2, Number.POSITIVE_INFINITY].map((max) => ({ count, max })),
  ),
  label: ({ count, max }) => `${count} 件・上限 ${max}`,
  model: ({ count, max }) => ({
    lines: [1, 2, 3].slice(0, Math.min(count, max)),
    callers: Math.min(count, max),
    more: count > max,
  }),
  driver: ({ count, max }, observe) => {
    try {
      const { tasks, handles, more } = openTasksOf('- [ ] 掃除\n'.repeat(count), () => [], max);
      observe('タスク', { lines: tasks.map(({ line }) => line), callers: handles.length, more });
    } catch (error) {
      observe('タスク', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('タスク', '上限までと続きの有無', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '続きがあるのに、ないと答える',
      history: { enumerated: '2 件・上限 1' },
      law: '上限までと続きの有無',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { lines: [1], callers: 1, more: false } })),
    },
  ],
});
