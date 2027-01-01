/** 古い応答で、共同編集者や公開範囲が前のものに戻らないことを、保存・公開・読み直しとの順番で調べる */

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { peopleKey } from './audience';
import {
  type AutosaveEvent,
  type AutosaveState,
  initialAutosave,
  laterPeople,
  newAutosave,
  type PublishTarget,
  transition,
  withLaterPeople,
} from './autosave';
import { draft, note, start } from './testing/autosave-scenario';

const audienceOf = ({ visibility, readers }: AutosaveState['target']) => [
  visibility,
  peopleKey(readers),
];
/** note-editor.tsx の loadLatest と同じく、読み始め（before）といま（now）の差を、届いた下書きに重ねる */
type Loaded = PublishTarget & { trashScope: string };
const loadedPeople = (loaded: Loaded, before: PublishTarget, now: Loaded) => {
  const shown = withLaterPeople(loaded, laterPeople(before, now));
  return [...audienceOf(shown), peopleKey(shown.coEditors), shown.trashScope];
};
/** 非公開のノートを開いた */
const hidden = ({ note: ref, target }: AutosaveState): Pick<AutosaveState, 'note' | 'target'> => ({
  note: { ...ref, visibility: 'private' } as AutosaveState['note'],
  target: { ...target, visibility: 'private' },
});

const person = { id: 'a', handle: 'a', displayName: '花子', disabled: false };
const invite = {
  type: 'coEditorsChanged',
  trashScope: 'b'.repeat(64),
  visibility: 'public',
  readers: [],
  coEditors: [person],
} satisfies AutosaveEvent;
const remove = { ...invite, coEditors: [] };
const reader = { ...person, id: 'b', handle: 'b' };
/** 公開範囲のダイアログで「変更を反映」を押して、確定した公開先 */
const limit = {
  type: 'audienceChanged',
  trashScope: 'c'.repeat(64),
  version: 1,
  current: {
    visibility: 'restricted',
    readers: [reader],
    coEditors: [],
    publishedRevision: start.target.publishedRevision,
    relationIds: [],
    relationsChanged: false,
  },
} satisfies AutosaveEvent;
const empty = { note: [], target: [] };
const limited = { ...empty, audience: ['restricted', 'b'], confirmed: ['restricted', 'b'] };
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
const take: AutosaveEvent = { type: 'takeOver', generation: 3 };
const replaced: AutosaveEvent = {
  type: 'takeOverFailed',
  message: '交代',
  current: {
    ...note(3, '新しい本文'),
    editing: { editor: person, generation: 4, startedAt: current.updatedAt, lastEditedAt: null },
  },
};
const saving: AutosaveEvent[] = [{ type: 'edited', draft: draft('追記') }, { type: 'save' }];
const conflict: AutosaveEvent = { type: 'conflicted', current };
const invited = { note: [person], target: [person] };
interface History {
  name: string;
  initial?: AutosaveState;
  events: AutosaveEvent[];
  /** events の前に読み始め、あとに届いた最新の下書き */
  loaded?: Loaded;
  expected: {
    trashScope?: string;
    note: (typeof person)[] | null;
    target: (typeof person)[];
    alternative?: (typeof person)[];
    privateReaders?: (typeof person)[];
    /** 公開範囲と読める人。画面に出すもの（audience）と、次の公開で確かめたことにするもの（confirmed） */
    audience?: string[];
    confirmed?: string[];
    /** 届いた下書きを画面に合わせたもの。公開範囲、読める人、共同編集者、移動の確認値の順 */
    loaded?: string[];
    /** 引き継ぎを断られたあとに表示している編集の番号と、画面の本文 */
    waiting?: [number, string];
    /** 結果の分からない公開を確かめ終えたあとの、公開のわけ */
    trouble?: AutosaveState['publishTrouble'];
  };
}

const histories: History[] = [
  {
    name: '共同編集者を確定したら同じ顔ぶれでも移動の確認値は新しいものを使う',
    events: [invite, { ...invite, trashScope: 'e'.repeat(64) }],
    expected: { ...invited, trashScope: 'e'.repeat(64) },
  },
  {
    name: '保存後にも招待が残る',
    events: [...saving, invite, { type: 'saved', current: note(2, '追記') }],
    expected: { ...invited, trashScope: 'b'.repeat(64) },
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
    expected: { ...empty, privateReaders: [], audience: ['private', ''] },
  },
  {
    name: '招待の応答で公開範囲も変わっていたら、画面にはいまの範囲を出し、公開先は確かめ直すまで変えない',
    events: [{ ...invite, visibility: 'restricted', readers: [reader] }],
    expected: {
      ...invited,
      audience: ['restricted', 'b'],
      confirmed: ['public', ''],
      trashScope: 'b'.repeat(64),
    },
  },
  {
    name: '結果の分からない公開を確かめても、そのあとに変えた公開範囲を戻さない',
    events: [
      publish,
      { type: 'failed', message: '切断', unknown: true },
      { type: 'publicationCheckFailed' },
      limit,
      { type: 'checkPublication' },
      {
        type: 'publicationChecked',
        published: {
          visibility: 'restricted',
          revision: 1,
          outdated: false,
          content: start.draft,
        },
      },
    ],
    expected: { ...limited, trouble: null },
  },
  {
    name: '保存を待つ間に招待しただけなら、保存の応答で届いた新しい公開範囲は使う',
    events: [
      ...saving,
      invite,
      {
        type: 'saved',
        current: { ...note(2, '追記'), visibility: 'restricted', readers: [reader] },
      },
    ],
    expected: { ...invited, audience: ['restricted', 'b'] },
  },
  {
    name: '招待を反映した保存の応答で別の画面が変えた公開先と移動の確認値を一緒に受け取る',
    events: [
      ...saving,
      invite,
      {
        type: 'saved',
        current: {
          ...note(2, '追記'),
          visibility: 'restricted',
          readers: [reader],
          coEditors: [person],
          trashScope: 'd'.repeat(64),
        },
      },
    ],
    expected: { ...invited, audience: ['restricted', 'b'], trashScope: 'd'.repeat(64) },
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
  {
    name: '変えた公開範囲は、先に送った保存の古い応答で戻さない',
    events: [
      ...saving,
      limit,
      { type: 'saved', current: { ...note(2, '追記'), coEditors: [person] } },
    ],
    expected: { ...limited, trashScope: 'c'.repeat(64) },
  },
  {
    name: '引き継ぐ前に交代したら新しい編集を表示する',
    events: [wait, take, replaced],
    expected: { ...empty, waiting: [4, '新しい本文'] },
  },
  {
    name: '引き継ぎを断られても、その間に確定した招待とゴミ箱の確認値を残す',
    events: [wait, take, invite, replaced],
    expected: { ...invited, waiting: [4, '新しい本文'], trashScope: invite.trashScope },
  },
  {
    name: '引き継ぎを断られても、その間に確定した公開先とゴミ箱の確認値を残す',
    events: [wait, take, limit, replaced],
    expected: { ...limited, waiting: [4, '新しい本文'], trashScope: limit.trashScope },
  },
  {
    name: '引き継ぐ前に交代しても入力中の原稿は残す',
    events: [...saving, { ...wait, since: null }, take, replaced],
    expected: { ...empty, waiting: [4, '追記'] },
  },
  {
    name: '変えた公開範囲は、引き継ぎの古い応答で戻さない',
    events: [wait, take, limit, taken],
    expected: limited,
  },
  {
    name: '公開範囲を変えたあとに招待しても、保存の古い応答でどちらも戻さない',
    events: [
      ...saving,
      limit,
      { ...invite, visibility: 'restricted', readers: [reader] },
      { type: 'saved', current: note(2, '追記') },
    ],
    expected: { ...limited, note: [person], target: [person] },
  },
  {
    name: '非公開から変えた公開範囲も、保存の古い応答で戻さない',
    initial: { ...start, ...hidden(start) },
    events: [
      ...saving,
      limit,
      { type: 'saved', current: { ...note(2, '追記'), visibility: 'private' } },
    ],
    expected: limited,
  },
  {
    name: '競合の比較相手でも、変えた公開範囲を使う',
    events: [...saving, conflict, limit],
    expected: { ...limited, alternative: [] },
  },
  {
    name: '公開を断られたあとに公開範囲を変えたら、その公開先を確かめたことにする',
    events: [publish, changed, limit],
    expected: limited,
  },
  {
    name: '公開中の版まで替わっていたら、公開の前に確かめ直させる',
    events: [{ ...limit, current: { ...limit.current, publishedRevision: 9 } }],
    expected: { ...limited, confirmed: ['public', ''], alternative: [] },
  },
  {
    name: '画面で公開範囲を確定したら移動の確認値も同時に変える',
    events: [limit],
    expected: { ...limited, trashScope: 'c'.repeat(64) },
  },
  {
    name: '作成前は公開範囲の変更を受け付けない',
    initial: newAutosave('新規'),
    events: [limit],
    expected: { note: null, target: [], confirmed: ['public', ''] },
  },
  {
    name: '下書きを読み込む間に公開範囲を変えたら、届いた古い公開範囲と共同編集者に戻さない',
    events: [limit],
    loaded: { ...current, coEditors: [person] },
    expected: {
      ...limited,
      trashScope: 'c'.repeat(64),
      loaded: ['restricted', 'b', '', 'c'.repeat(64)],
    },
  },
  {
    name: '下書きの読み直しより先に招待が終わったら、古い応答で招待と確認値を戻さない',
    events: [invite],
    loaded: current,
    expected: { ...invited, loaded: ['public', '', 'a', 'b'.repeat(64)] },
  },
  {
    name: '下書きを読み込む間に招待しただけなら、届いた新しい公開範囲は使い、招待は残す',
    events: [invite],
    loaded: { ...limit.current, coEditors: [person], trashScope: 'd'.repeat(64) },
    expected: { ...invited, loaded: ['restricted', 'b', 'a', 'd'.repeat(64)] },
  },
  {
    name: '下書きを読み込む間に招待しても、届いた下書きが非公開なら共同編集者を付けない',
    events: [invite],
    loaded: { ...current, visibility: 'private' },
    expected: { ...invited, loaded: ['private', '', '', 'a'.repeat(64)] },
  },
  {
    name: '最新の下書きを読んでいる間に、保存だけが済んだ（ほかの画面での変更を残す）',
    events: [...saving, { type: 'saved', current: note(2, '追記') }],
    loaded: { ...limit.current, coEditors: [person], trashScope: 'd'.repeat(64) },
    expected: { ...empty, loaded: ['restricted', 'b', 'a', 'd'.repeat(64)] },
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
  owns: [
    'lib/autosave.ts#transition',
    'lib/autosave.ts#withLaterPeople',
    'lib/autosave.ts#laterPeople',
  ],
  law: {
    statement:
      '応答が前後しても、原稿と公開先と比較相手の共同編集者と、変えた公開範囲と読める人を巻き戻さない',
    authority: 'note-editor.tsx の onCoEditorsChange・onAudienceChange と autosave.test.ts',
    limits: '一人の招待と解除と、「指定した人だけ」への 1 回の変更。サーバーの権限判定は含めない。',
  },
  histories,
  label: ({ name }) => name,
  model: ({ expected }) => expected,
  driver: ({ initial = start, events, loaded, expected }, observe) => {
    let result: unknown;
    try {
      let state = initial;
      for (const event of events) state = transition(state, event).state;
      // 競合中は比較相手、公開先が違えば確かめ直す相手も画面に出る。
      const alternative =
        state.status.kind === 'conflict' ? state.status.current : state.targetChanged;
      result = {
        ...(expected.trashScope
          ? { trashScope: state.note.id === null ? null : state.note.trashScope }
          : {}),
        note: state.note.id === null ? null : state.note.coEditors,
        target: state.target.coEditors,
        ...(state.note.id !== null && state.note.visibility === 'private'
          ? { privateReaders: state.note.readers }
          : {}),
        ...(alternative ? { alternative: alternative.coEditors } : {}),
        // 公開範囲を変える順番でだけ、公開範囲と読める人も照合する
        ...(expected.confirmed ? { confirmed: audienceOf(state.target) } : {}),
        ...(expected.audience && state.note.id !== null
          ? { audience: audienceOf(state.note) }
          : {}),
        ...('waiting' in expected && {
          waiting:
            state.status.kind === 'beingEdited'
              ? [state.status.current.editing?.generation, state.draft.markdown]
              : null,
        }),
        ...('trouble' in expected ? { trouble: state.publishTrouble } : {}),
        ...(loaded && initial.note.id !== null && state.note.id !== null
          ? { loaded: loadedPeople(loaded, initial.note, state.note) }
          : {}),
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
