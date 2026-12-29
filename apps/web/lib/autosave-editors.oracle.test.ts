import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  type AutosaveEvent,
  type AutosaveState,
  initialAutosave,
  newAutosave,
  transition,
} from './autosave';
import { draft, note, start } from './testing/autosave-scenario';

const person = { id: 'a', handle: 'a', displayName: '花子', disabled: false };
const invite = {
  type: 'coEditorsChanged',
  visibility: 'public',
  coEditors: [person],
} satisfies AutosaveEvent;
const remove = { ...invite, coEditors: [] };
const current = note(2, '元');
const publish: AutosaveEvent = {
  type: 'publish',
  confirmed: { draft: start.draft, target: start.target, audience: start.target },
};
const changed: AutosaveEvent = {
  type: 'targetChanged',
  current: { ...current, publishedRevision: 1 },
};
const taken: AutosaveEvent = { type: 'tookOver', current };
const wait: AutosaveEvent = { type: 'beingEdited', since: start.note, current };
const take: AutosaveEvent = { type: 'takeOver' };
const saving: AutosaveEvent[] = [{ type: 'edited', draft: draft('追記') }, { type: 'save' }];
const conflict: AutosaveEvent = { type: 'conflicted', current };
const invited = { note: [person], target: [person] };
const empty = { note: [], target: [] };

interface History {
  name: string;
  initial?: AutosaveState;
  events: AutosaveEvent[];
  expected: {
    note: (typeof person)[] | null;
    target: (typeof person)[];
    alternative?: (typeof person)[];
    privateReaders?: (typeof person)[];
  };
}

const histories: History[] = [
  {
    name: '保存後にも招待が残る',
    events: [...saving, invite, { type: 'saved', current: note(2, '追記') }],
    expected: invited,
  },
  {
    name: '送信後に外した人を古い応答で戻さない',
    events: [
      ...saving,
      invite,
      remove,
      { type: 'saved', current: { ...note(2, '追記'), coEditors: [person] } },
    ],
    expected: empty,
  },
  {
    name: '引き継ぎの前に招待した人が応答で外れていたら戻さない',
    events: [wait, invite, take, taken],
    expected: empty,
  },
  {
    name: 'ほかの画面で非公開になったら遅い保存の応答で読者も共同編集者も戻さない',
    events: [
      ...saving,
      { ...remove, visibility: 'private' },
      {
        type: 'saved',
        current: {
          ...note(2, '追記'),
          visibility: 'restricted',
          readers: [{ ...person, id: 'b', handle: 'b' }],
          coEditors: [person],
        },
      },
    ],
    expected: { ...empty, privateReaders: [] },
  },
  {
    name: '公開後にも招待が残る',
    events: [publish, invite, { type: 'published', note: { ...current, publishedRevision: 1 } }],
    expected: invited,
  },
  { name: '引き継ぎの応答が招待より遅い', events: [wait, take, invite, taken], expected: invited },
  {
    name: '引き継ぎ直すときは前回の招待を持ち越さない',
    events: [wait, take, invite, { type: 'takeOverFailed', message: '失敗' }, remove, take, taken],
    expected: empty,
  },
  {
    name: '作成前は招待を受け付けない',
    initial: newAutosave('新規'),
    events: [invite],
    expected: { note: null, target: [] },
  },
  {
    name: '非公開の原稿に遅れて招待が届いても戻さない',
    initial: initialAutosave({ ...current, visibility: 'private' }),
    events: [invite],
    expected: { ...empty, privateReaders: [] },
  },
  ...[true, false].flatMap<History>((first) => {
    const order = first ? '招待が先' : '招待が後';
    const alternative = { ...invited, alternative: [person] };
    return [
      {
        name: `公開先の再確認にも招待が残る（${order}）`,
        events: [publish, ...(first ? [invite, changed] : [changed, invite])],
        expected: alternative,
      },
      {
        name: `競合相手にも招待が残る（${order}）`,
        events: [...saving, ...(first ? [invite, conflict] : [conflict, invite])],
        expected: alternative,
      },
    ];
  }),
];

oracleProperty({
  id: 'autosave-editors',
  owns: ['lib/autosave.ts#transition', 'lib/autosave.ts#withLaterCoEditors'],
  law: {
    statement: '応答が前後しても、原稿と公開先と比較相手の共同編集者を巻き戻さない',
    authority: 'note-editor.tsx の onCoEditorsChange と autosave.test.ts',
    limits: '一人の招待と解除。サーバーの権限判定は含めない。',
  },
  histories,
  label: ({ name }) => name,
  model: ({ expected }) => expected,
  driver: ({ initial = start, events }, observe) => {
    let result: unknown;
    try {
      let state = initial;
      for (const event of events) state = transition(state, event).state;
      // 競合中は比較相手、公開先が違えば確かめ直す相手も画面に出る。
      const alternative =
        state.status.kind === 'conflict' ? state.status.current : state.targetChanged;
      result = {
        note: state.note.id === null ? null : state.note.coEditors,
        target: state.target.coEditors,
        ...(state.note.id !== null && state.note.visibility === 'private'
          ? { privateReaders: state.note.readers }
          : {}),
        ...(alternative ? { alternative: alternative.coEditors } : {}),
      };
    } catch (error) {
      result = { threw: String(error) };
    }
    observe('共同編集者', result);
  },
  check: (_, trace, expected) =>
    differs('共同編集者', '招待と解除', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '遅い応答で招待を取り消す',
      law: '招待と解除',
      history: { enumerated: '保存後にも招待が残る' },
      corrupt: () => [{ checkpoint: '共同編集者', value: empty }],
    },
  ],
});
