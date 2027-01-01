/** 作成の応答と移動先の組み合わせで、別のノートの URL を書き換えないことを調べる */

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  type AutosaveEvent,
  createdNote,
  editPathOnceCreated,
  editsOtherNote,
  newAutosave,
  transition,
} from './autosave';
import { draft, note } from './testing/autosave-scenario';

const save = { type: 'save' } as const;
const sending: AutosaveEvent[] = [{ type: 'edited', draft: draft('初稿') }, save];
const lost: AutosaveEvent[] = [...sending, { type: 'failed', unknown: true, message: '応答なし' }];
const first = note(0, '初稿');
const second = { ...note(0, '初稿'), id: 'n10' };

const uuid = '12345678-1234-4567-89ab-123456789abc';
const editPages = {
  [uuid]: '/notes/12345678-1234-4567-89ab-123456789abc/edit',
  n1: '/notes/n1/edit',
  n10: '/notes/n10/edit',
};
const stages: [name: string, events: AutosaveEvent[], created: keyof typeof editPages | null][] = [
  ['開いた直後', [], null],
  ['作成中', sending, null],
  ['応答を失った', lost, null],
  ['最初のノートを作成', [...sending, { type: 'created', current: first }], 'n1'],
  ['UUID のノートを作成', [...sending, { type: 'created', current: { ...first, id: uuid } }], uuid],
  ['次のノートを作成', [...sending, { type: 'created', current: second }], 'n10'],
  ['再送して作成を確認', [...lost, save, { type: 'created', current: first }], 'n1'],
  [
    '再送で別の画面の編集と競合',
    [...lost, save, { type: 'conflicted', current: note(1, '別の画面') }],
    'n1',
  ],
];

// 戻る・進むで来る書く画面は、ID の先頭が同じでも別の原稿。読む画面では取り違えを判定しない。
const pages = [
  { path: '/notes/new', editing: null },
  { path: '/notes', editing: null },
  { path: `/notes/${uuid}`, editing: null },
  { path: editPages[uuid], editing: uuid },
  { path: '/notes/n1', editing: null },
  { path: '/notes/n10', editing: null },
  { path: '/notes/n1/edit', editing: 'n1' },
  { path: '/notes/n10/edit', editing: 'n10' },
];
const checkpoint = '移動先';
oracleProperty({
  id: 'autosave-navigation',
  owns: [
    'lib/autosave.ts#createdNote',
    'lib/autosave.ts#editPathOnceCreated',
    'lib/autosave.ts#editsOtherNote',
  ],
  law: {
    statement:
      '作成を確認して新規作成の画面にいるときだけ URL を置き換え、ほかのノートの書く画面では原稿の取り違えを検知する',
    authority:
      'autosave.test.ts の editPathOnceCreated と editsOtherNote、autosave.ts の conflictWith のコメント',
    limits: '列挙した作成履歴と移動先の全組み合わせ。ブラウザーの履歴の書き換えは含めない。',
  },
  histories: stages.flatMap(([name, events, created]) =>
    pages.map(({ path, editing }) => ({ name, events, created, path, editing })),
  ),
  label: ({ name, path }) => `${name}・${path}`,
  model: ({ created, path, editing }) => ({
    id: created,
    replace: path === '/notes/new' && created ? editPages[created] : null,
    other: editing !== null && editing !== created,
  }),
  driver: ({ events, path }, observe) => {
    try {
      let state = newAutosave('原稿');
      for (const event of events) state = transition(state, event).state;
      const created = createdNote(state);
      observe(checkpoint, {
        id: created === null ? null : created.id,
        replace: editPathOnceCreated(state, path),
        other: editsOtherNote(state, path),
      });
    } catch (error) {
      observe(checkpoint, { threw: String(error) });
    }
  },
  check: (_, trace, expected) =>
    differs(checkpoint, '原稿とURL', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '作成の応答で移動先の URL まで書き換える',
      history: { enumerated: '最初のノートを作成・/notes' },
      law: '原稿とURL',
      corrupt: () => [{ checkpoint, value: { id: 'n1', replace: '/notes/n1/edit', other: false } }],
    },
    {
      name: '戻った先に次の原稿を出す',
      history: { enumerated: '次のノートを作成・/notes/n1/edit' },
      law: '原稿とURL',
      corrupt: () => [{ checkpoint, value: { id: 'n10', replace: null, other: false } }],
    },
  ],
});
