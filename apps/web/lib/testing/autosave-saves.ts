/** 離れるときの保存と確認、保存中の追記、応答を失った更新、関係の付け外し、修正提案の反映の場面 */

import type { AutosaveEvent } from '../autosave';
import { initialAutosave, targetOf } from '../autosave';
import { draft, note, relation, type Scenario, start } from './autosave-scenario';

const first = draft('甲');
const next = draft('乙');
const edit = { type: 'edited', draft: first } as const;
const append = { type: 'edited', draft: next } as const;
const save = { type: 'save' } as const;
const hidden = { type: 'hidden' } as const;
const saved = { type: 'saved', current: note(2, '甲') } as const;
const lost = { type: 'failed', unknown: true, message: '応答なし' } as const;
const refused = {
  type: 'failed',
  unknown: false,
  message: '要ログイン',
  loginRequired: true,
} as const;
const publish = {
  type: 'publish',
  confirmed: { draft: start.draft, target: start.target, audience: start.target },
} as const satisfies AutosaveEvent;
const saving = [edit, save];
const update = { kind: 'update', draft: next } as const;
const unknown = { kind: 'unknown', checking: true, sent: start.draft } as const;
const error = { kind: 'error', message: '要ログイン', loginRequired: true } as const;

function sequence(name: string, events: AutosaveEvent[], expected: Scenario['expected']): Scenario {
  return { name, initial: start, events, expected };
}

/** 関係を 2 つ付けたノート */
const related = (version: number, relationIds: string[]) => ({
  ...note(version, '元'),
  relationIds,
  relationsChanged: true,
});
const both = related(1, ['r1', 'r2']);
const removed: AutosaveEvent = { type: 'removeRelation', id: 'r1' };
const removing = { kind: 'saving', sent: start.draft, flush: false, relation: 'removing' } as const;
const add: AutosaveEvent = { type: 'addRelation', relation };
const notFound: AutosaveEvent = { type: 'relationRefused', message: '文がない' };
const all = related(2, ['r1', 'r2', 'r3']);
const added: AutosaveEvent = { type: 'saved', current: all };
/** 関係を付けたノートの、公開の確認の確定 */
const confirmed: AutosaveEvent = {
  ...publish,
  confirmed: { ...publish.confirmed, target: targetOf(both) },
};
const relations = (
  name: string,
  events: AutosaveEvent[],
  expected: Scenario['expected'],
): Scenario => ({
  name,
  initial: initialAutosave(both),
  events,
  expected,
});

/** 「元」を「案」に直す修正提案 */
const suggestion = { id: 's1', fix: { at: 0, original: '元', replacement: '案' } };
const apply = { type: 'applySuggestion', suggestion, version: 1 } as const;
/** 関係を 1 つ付ける提案。本文は変えない */
const adopt = { ...apply, suggestion: { id: 's1', fix: null } };
const fixed = draft('案');
const failure = { message: 'ログインが切れた', loginRequired: true };
const refusal = { type: 'suggestionRefused', ...failure, current: null } as const;
/** 書き足した分と一緒に、反映したあとの文も本文に残した */
const kept = { id: 's1', failure: 'kept' } as const;
const shown = { type: 'shownAgain', since: start.note, current: note(2, '他') } as const;

export const saves: Scenario[] = [
  sequence('修正提案の反映は、直した本文を画面に出し、保存と同じ枠で送る', [apply], {
    state: {
      draft: fixed,
      saved: start.draft,
      status: { kind: 'saving', sent: fixed, flush: false, applying: 's1' },
      lastSuggestion: undefined,
    },
    save: { kind: 'applySuggestion', id: 'n1', version: 1, suggestionId: 's1', draft: fixed },
    label: 'saving',
  }),
  sequence('関係の提案の反映は、本文を変えずに送る', [adopt], {
    state: {
      draft: start.draft,
      status: { kind: 'saving', sent: start.draft, applying: 's1', relation: 'adopting' },
    },
    save: { kind: 'applySuggestion', suggestionId: 's1', version: 1, draft: start.draft },
    label: 'saving',
  }),
  sequence('反映できた関係の提案は、付いた関係を公開先に加える', [adopt, added], {
    state: {
      note: { version: 2 },
      target: { relationIds: all.relationIds },
      draft: start.draft,
      lastSuggestion: { id: 's1', failure: null },
    },
    save: null,
    label: 'saved',
  }),
  sequence(
    '関係の提案の反映を待つ間に書いた分は、付いたあとに続けて保存する',
    [adopt, append, save, added],
    {
      state: { draft: next, target: { relationIds: all.relationIds } },
      save: { ...update, version: 2 },
    },
  ),
  sequence(
    '採用の応答を失い、保存し直しても付いていなければ、確認できなかったと知らせる',
    [adopt, lost, save, { type: 'saved', current: note(2, '元') }],
    {
      state: { draft: start.draft, lastSuggestion: { id: 's1', failure: 'unconfirmed' } },
      label: 'saved',
    },
  ),
  sequence('採用を断られたら、待つ間に書き足していても、わけを残す', [adopt, append, refusal], {
    state: { draft: next, lastSuggestion: { id: 's1', failure } },
  }),
  sequence(
    '採用を断られたら、待つ間に押した公開は続けない',
    [adopt, append, { ...publish, confirmed: { ...publish.confirmed, draft: next } }, refusal],
    { state: { publishWanted: null }, save: null },
  ),
  sequence(
    '採用を断られたときにほかの画面が先に書いていて、手元の入力が残れば、読み直したとは言わない',
    [adopt, append, { ...refusal, current: note(2, '他') }],
    {
      state: {
        status: { kind: 'conflict' },
        lastSuggestion: { id: 's1', failure: 'unconfirmed' },
      },
    },
  ),
  sequence(
    '採用する間にほかの人が編集を始めていたら、確認できなかったと知らせる',
    [adopt, { type: 'beingEdited', since: null, current: note(2, '他') }],
    { state: { lastSuggestion: { id: 's1', failure: 'unconfirmed' } } },
  ),
  sequence(
    '採用できたか分からないことは、手元の入力を捨てても忘れない',
    [
      adopt,
      append,
      { ...refusal, current: note(2, '他') },
      { type: 'loadLatest', since: next, current: note(2, '他') },
    ],
    { state: { draft: draft('他'), lastSuggestion: { id: 's1', failure: 'unconfirmed' } } },
  ),
  sequence(
    '反映できた修正提案は、次の版に保存したものとして続ける',
    [apply, { type: 'saved', current: note(2, '案') }],
    {
      state: {
        note: { version: 2 },
        saved: fixed,
        draft: fixed,
        lastSuggestion: { id: 's1', failure: null },
      },
      save: null,
      label: 'saved',
    },
  ),
  sequence(
    'ほかの画面が先に反映して続きを書いていれば、その続きを出す',
    [apply, { type: 'saved', current: note(3, '案の続き') }],
    {
      state: {
        note: { version: 3 },
        draft: draft('案の続き'),
        lastSuggestion: { id: 's1', failure: null },
      },
      save: null,
      label: 'saved',
    },
  ),
  sequence('反映を断られたら、本文を元に戻してわけを出す', [apply, refusal], {
    state: { draft: start.draft, lastSuggestion: { id: 's1', failure } },
    save: null,
    label: 'saved',
  }),
  sequence(
    '下書きがほかの画面で変わっていて断られたら、いまの下書きを出す',
    [apply, { ...refusal, current: note(2, '他') }],
    {
      state: {
        note: { version: 2 },
        draft: draft('他'),
        lastSuggestion: { id: 's1', failure },
      },
      save: null,
      label: 'saved',
    },
  ),
  sequence(
    '反映を待つ間に元に戻し、ほかの画面で変わっていて断られたら、いまの下書きを出す',
    [apply, { type: 'edited', draft: start.draft }, { ...refusal, current: note(2, '他') }],
    { state: { draft: draft('他'), status: { kind: 'idle' } }, save: null, label: 'saved' },
  ),
  sequence(
    '断られたあとにほかの画面で書かれた下書きへ合わせても、わけを残す',
    [apply, refusal, shown],
    {
      state: {
        draft: draft('他'),
        publishTrouble: null,
        lastSuggestion: { id: 's1', failure },
      },
      label: 'saved',
    },
  ),
  sequence(
    '公開できなかったあとにほかの画面で書かれた下書きを読んだら、その続きから書く',
    [publish, { ...lost, unknown: false }, shown],
    {
      state: { draft: draft('他'), publishTrouble: { kind: 'failed', message: lost.message } },
      label: 'saved',
    },
  ),
  sequence(
    '公開できたか分からない間は、ほかの画面で書かれた下書きに合わせない',
    [publish, lost, shown],
    { state: { draft: start.draft, publishTrouble: unknown } },
  ),
  sequence(
    '反映を待つ間に書き足して断られたら、書いた分を消さず、本文を元に戻していないと知らせる',
    [apply, append, refusal],
    { state: { draft: next, lastSuggestion: kept }, label: 'unsaved' },
  ),
  sequence(
    '反映を待つ間に書き足し、ほかの画面で変わっていて断られたら、どちらを残すか選ばせる',
    [apply, append, { ...refusal, current: note(2, '他') }],
    { state: { draft: next, status: { kind: 'conflict' }, lastSuggestion: kept }, save: null },
  ),
  sequence(
    '断られたときに残した本文を捨てて読み直したら、元に戻していないとは、もう知らせない',
    [
      apply,
      append,
      { ...refusal, current: note(2, '他') },
      { type: 'loadLatest', since: next, current: note(2, '他') },
    ],
    { state: { draft: draft('他'), status: { kind: 'idle' }, lastSuggestion: undefined } },
  ),
  sequence(
    '断られたときに残した本文の変更を破棄したら、元に戻していないとは、もう知らせない',
    [apply, append, refusal, { type: 'discard' }],
    { state: { draft: start.draft, lastSuggestion: undefined }, save: null, label: 'saved' },
  ),
  sequence(
    '断られたわけを見終えたら、もう知らせない',
    [apply, refusal, { type: 'suggestionNoted' }],
    { state: { draft: start.draft, lastSuggestion: undefined }, save: null, label: 'saved' },
  ),
  sequence(
    '反映を待つ間にページを離れて断られたら、書き足した分をすぐ保存する',
    [apply, append, save, refusal],
    { save: { ...update, version: 1 } },
  ),
  sequence(
    '反映の応答を失ったら、直した本文を保存し直し、届いていれば続ける',
    [apply, lost, save, { type: 'conflicted', current: note(2, '案') }],
    { state: { note: { version: 2 }, saved: fixed, draft: fixed }, save: null, label: 'saved' },
  ),
  sequence(
    '反映しようとしてほかの人の編集が分かったら、その人の書いた内容を映す',
    [apply, { type: 'beingEdited', since: null, current: note(2, '他') }],
    { state: { draft: draft('他'), status: { kind: 'beingEdited' } }, save: null, label: null },
  ),
  sequence('反映を待っていないときに届いた断りでは、何も変えない', [refusal], {
    state: { draft: start.draft, status: { kind: 'idle' }, lastSuggestion: undefined },
    save: null,
    label: 'saved',
  }),
  sequence('保存を待つ間に届いた断りでは、保存を取り消さない', [edit, save, refusal], {
    state: { draft: first, status: { kind: 'saving' }, lastSuggestion: undefined },
    save: null,
    label: 'saving',
  }),
  ...(
    [
      ['ほかのバージョンで決めた', [], { ...apply, version: 2 }],
      [
        '直す文がその場所にない',
        [],
        { ...apply, suggestion: { ...suggestion, fix: { ...suggestion.fix, at: 1 } } },
      ],
      ['保存していない入力がある', [edit], apply],
    ] satisfies [string, AutosaveEvent[], AutosaveEvent][]
  ).map(([name, before, event]) =>
    sequence(`${name}修正提案は反映しない`, [...before, event], {
      state: {
        draft: before.length === 0 ? start.draft : first,
        status: { kind: 'idle' },
        lastSuggestion: undefined,
      },
      save: null,
    }),
  ),
  relations('関係の追加は、保存した版に付けて、保存と同じ枠で送る', [add], {
    state: { status: { kind: 'saving', relation: 'adding' }, relationToAdd: {} },
    save: {
      kind: 'changeRelations',
      id: 'n1',
      version: 1,
      change: { add: [relation] },
      draft: start.draft,
    },
    additionFailed: false,
  }),
  relations('付いた関係は、公開の確認に出し、付けようとしたことを忘れる', [add, added], {
    state: { target: { relationIds: ['r1', 'r2', 'r3'] }, relationToAdd: undefined },
    label: 'saved',
    additionFailed: false,
  }),
  relations('保存していない入力があるときは、関係を付けない', [edit, add], {
    state: { relationToAdd: undefined, status: { kind: 'idle' } },
    save: null,
  }),
  relations('断られた関係は、わけを知らせ、保存の失敗にはしない', [add, notFound], {
    state: { relationToAdd: { refused: '文がない' }, note: { version: 1 } },
    save: null,
    label: 'saved',
    additionFailed: true,
  }),
  relations('断られた関係を直して送ると、前のわけを下ろす', [add, notFound, add], {
    state: { relationToAdd: { refused: undefined } },
    save: { kind: 'changeRelations', version: 1 },
    additionFailed: false,
  }),
  relations(
    '断られた関係を付けるのをやめると、知らせを下ろす',
    [add, notFound, { type: 'additionDropped' }],
    {
      state: { relationToAdd: undefined },
      save: null,
      additionFailed: false,
    },
  ),
  relations(
    '送っている間に付けるのをやめたら、断られても知らせず、次の保存を送れる',
    [add, { type: 'additionDropped' }, notFound, append, save],
    {
      state: { relationToAdd: undefined, status: { kind: 'saving' } },
      save: { ...update, version: 1 },
      additionFailed: false,
    },
  ),
  relations('関係を断られたら、付けるのを待っていた公開は送らない', [add, confirmed, notFound], {
    state: { publishWanted: null, status: { kind: 'idle' } },
    save: null,
  }),
  relations(
    '送っている間に付けるのをやめて公開したら、断られても公開を送る',
    [add, { type: 'additionDropped' }, confirmed, notFound],
    { save: { kind: 'publish', version: 1 } },
  ),
  relations('断られたことは、次の保存の間も知らせておく', [add, notFound, append, save], {
    save: { ...update, version: 1 },
    additionFailed: true,
  }),
  relations(
    '関係を送る間にページを離れたら、断られても残りの入力を送る',
    [add, append, save, notFound],
    {
      save: { ...update, version: 1 },
    },
  ),
  relations('関係を断られても、送る間の入力は止まるのを待つ', [add, append, notFound], {
    state: { status: { kind: 'idle' }, draft: next },
    save: null,
  }),
  relations('関係を付けていないときの断りは、気にしない', [edit, save, notFound], {
    state: { status: { kind: 'saving' }, relationToAdd: undefined },
  }),
  relations(
    '届いてから断りが重なっても、状態を変えない',
    [add, notFound, edit, { ...notFound, message: '別' }],
    {
      state: { relationToAdd: { refused: '文がない' } },
    },
  ),
  relations('付けたかが分からない間は、付けられなかったと言わない', [add, lost], {
    additionFailed: false,
  }),
  relations(
    '応答を失った関係の追加が届いていれば、入力を続けて保存する',
    [add, lost, append, save, { type: 'conflicted', current: all }],
    { state: { target: { relationIds: ['r1', 'r2', 'r3'] } }, save: { ...update, version: 2 } },
  ),
  relations(
    '応答を失った関係の追加が届いていなければ、知らせる',
    [add, lost, save, { type: 'saved', current: related(2, ['r1', 'r2']) }],
    { label: 'saved', additionFailed: true },
  ),
  relations(
    'ほかの画面がほかの関係を付けたために付けられなければ、付いたと取り違えない',
    [add, { type: 'conflicted', current: related(2, ['r1', 'r2', 'r9']) }],
    { state: { target: { relationIds: ['r1', 'r2', 'r9'] } }, additionFailed: true },
  ),
  relations(
    'ほかの画面が先に書いていて付けられなければ、読み直しても知らせる',
    [
      add,
      {
        type: 'beingEdited',
        since: null,
        current: { ...related(3, ['r1', 'r2', 'r9']), ...draft('他') },
      },
    ],
    { state: { target: { relationIds: ['r1', 'r2', 'r9'] } }, additionFailed: true },
  ),
  relations('関係の解除は、保存した版に付けて、保存と同じ枠で送る', [removed], {
    state: { status: removing },
    save: {
      kind: 'changeRelations',
      id: 'n1',
      version: 1,
      change: { remove: ['r1'] },
      draft: start.draft,
    },
    label: 'saving',
  }),
  relations(
    '外した関係は、公開の確認にも出さない',
    [removed, { type: 'saved', current: related(2, ['r2']) }],
    {
      state: { note: { version: 2, relationIds: ['r2'] }, target: { relationIds: ['r2'] } },
      label: 'saved',
    },
  ),
  relations(
    '関係の解除を送る間の入力は、新しい版に保存する',
    [removed, append, save, { type: 'saved', current: related(2, ['r2']) }],
    { save: { kind: 'update', version: 2, draft: next } },
  ),
  relations(
    '応答を失った関係の解除が届いていれば、入力を続けて保存する',
    [removed, lost, append, save, { type: 'conflicted', current: related(2, ['r2']) }],
    { state: { target: { relationIds: ['r2'] } }, save: { ...update, version: 2 } },
  ),
  ...(
    [
      ['断られたら', [removed, refused], { ...both, version: 1 }],
      [
        '応答を失い、届いていなければ',
        [removed, lost, save, { type: 'saved', current: related(2, ['r1', 'r2']) }],
        related(2, ['r1', 'r2']),
      ],
      [
        'ほかの画面が本文を変えずに先に書いていれば',
        [removed, { type: 'conflicted', current: related(2, ['r1', 'r2', 'r3']) }],
        related(2, ['r1', 'r2', 'r3']),
      ],
    ] satisfies [string, AutosaveEvent[], ReturnType<typeof related>][]
  ).flatMap(([name, events, { version, relationIds }]) => [
    relations(`関係の解除は、${name}、付いたままにして外せなかったと知らせる`, events, {
      state: { note: { version }, target: { relationIds }, relationToRemove: 'r1' },
      save: null,
      removalFailed: true,
    }),
    relations(
      `関係の解除は、${name}、知らせたあとの保存でも自動では外し直さない`,
      [...events, append, save],
      {
        save: { ...update, version },
        removalFailed: true,
      },
    ),
  ]),
  relations(
    '関係を外そうとしてほかの人の編集が分かったら、入力はないので、その人の書いた内容を映す',
    [
      removed,
      {
        type: 'beingEdited',
        since: null,
        current: { ...related(2, ['r1', 'r2']), ...draft('他') },
      },
    ],
    { state: { draft: draft('他'), status: { kind: 'beingEdited' } }, removalFailed: true },
  ),
  ...(
    [
      [
        '応答を失ったあと、ほかの画面で本文も変わっていても',
        [
          removed,
          lost,
          save,
          { type: 'conflicted', current: { ...related(3, ['r2']), ...draft('他') } },
        ],
        { state: { status: { kind: 'conflict' } } },
      ],
      [
        '応答の本文が違っていても',
        [removed, { type: 'saved', current: { ...related(3, ['r2']), ...draft('他') } }],
        { state: { status: { kind: 'conflict' } } },
      ],
      [
        '断られたあと、ほかの画面で外れたと公開先を確かめ直して分かったら',
        [
          removed,
          refused,
          save,
          {
            type: 'audienceChanged',
            trashScope: 'a'.repeat(64),
            version: 2,
            current: related(2, ['r2']),
          },
        ],
        {},
      ],
      [
        'ほかの人の編集が分かって、外れた下書きに合わせたら',
        [removed, { type: 'beingEdited', since: null, current: related(2, ['r2']) }],
        { state: { relationToRemove: undefined } },
      ],
    ] satisfies [string, AutosaveEvent[], Scenario['expected']][]
  ).map(([name, events, expected]) =>
    relations(`外れている関係は、${name}、外せなかったと言わない`, events, {
      ...expected,
      removalFailed: false,
    }),
  ),
  relations(
    '外す前に読んだ公開範囲の応答があとから届いても、外した関係を戻さない',
    [
      removed,
      { type: 'saved', current: related(2, ['r2']) },
      {
        type: 'audienceChanged',
        trashScope: 'a'.repeat(64),
        version: 1,
        current: { ...both, visibility: 'private' },
      },
    ],
    { state: { target: { visibility: 'private', relationIds: ['r2'] } } },
  ),
  relations('外せたかが分からない間は、外せなかったと言わない', [removed, lost], {
    removalFailed: false,
  }),
  relations('外している間は、外せなかったと言わない', [removed], { removalFailed: false }),
  relations(
    '外せなかったと知らせたあとに外せたら、知らせを下ろす',
    [removed, refused, save, removed, { type: 'saved', current: related(2, ['r2']) }],
    { state: { relationToRemove: undefined }, label: 'saved', removalFailed: false },
  ),
  relations(
    'ほかの画面で公開先が変わったあとに外した関係は、確かめ直しても戻らない',
    [
      {
        type: 'publicationSeen',
        current: { visibility: 'private', publishedRevision: null },
      },
      removed,
      { type: 'saved', current: related(2, ['r2']) },
      { type: 'acceptTarget' },
    ],
    { state: { target: { visibility: 'private', relationIds: ['r2'] } } },
  ),
  ...(
    [
      ['入力を保存していない', [edit]],
      ['保存を送っている', saving],
      [
        '公開を送っている',
        [
          {
            ...publish,
            confirmed: { ...publish.confirmed, target: targetOf(both), audience: targetOf(both) },
          },
        ],
      ],
      ['関係の解除を送っている', [removed]],
      ['保存できたか分からない', [removed, lost]],
    ] satisfies [string, AutosaveEvent[]][]
  ).map(([name, events]) =>
    relations(`${name}間は、関係を外さない`, [...events, removed], { save: null }),
  ),
  sequence('入力だけなら離れる前に確認する', [edit], { label: 'unsaved', confirmLeave: true }),
  sequence('未入力で離れるときは確認しない', [], { label: 'saved', confirmLeave: false }),
  ...[
    { uploading: 1, failed: 0 },
    { uploading: 0, failed: 1 },
  ].map((attachments) => ({
    name: attachments.uploading ? '添付を送信中' : '添付の送信に失敗',
    initial: start,
    events: [],
    attachments,
    expected: { confirmLeave: true },
  })),
  sequence('保存の応答までは保存中', saving, { label: 'saving', confirmLeave: true }),
  sequence('公開の応答までは公開中', [publish], { label: 'publishing', confirmLeave: true }),
  sequence('保存した時刻はサーバーの応答に従う', [...saving, saved], {
    state: { lastSavedAt: saved.current.updatedAt, saved: first },
    label: 'saved',
  }),
  sequence(
    'AI の編集が下書きに残っているかはサーバーの応答に従う',
    [...saving, { ...saved, current: { ...saved.current, hasUnpublishedAgentEdits: true } }],
    { state: { note: { hasUnpublishedAgentEdits: true } } },
  ),
  sequence('同じ入力を映し直しても失敗を取り下げない', [...saving, refused, edit], {
    state: { status: error, updatesInDoubt: [] },
    label: 'failed',
  }),
  sequence('書き始めれば保存の失敗を取り下げる', [...saving, refused, append], {
    label: 'unsaved',
  }),
  sequence(
    '保存待ちでの公開が失敗したら予約を取り消す',
    [edit, { ...publish, confirmed: { ...publish.confirmed, draft: first } }, refused],
    { state: { publishWanted: null, status: error } },
  ),
  sequence('二度応答を失っても同じ原稿は一つだけ覚える', [...saving, lost, save, lost], {
    state: { updatesInDoubt: [first] },
  }),
  sequence('別の原稿も応答を失ったら両方残す', [...saving, lost, append, save, lost], {
    state: { updatesInDoubt: [first, next] },
  }),
  sequence('裏に回ったら未送信の入力を送る', [edit, hidden], {
    save: { kind: 'update', draft: first },
  }),
  sequence('入力がなければ裏に回っても保存しない', [hidden], { save: null }),
  sequence('保存中に追記がなければ送信を急がない', [...saving, hidden], {
    state: { status: { flush: false } },
    save: null,
  }),
  ...[save, hidden].flatMap((event) => [
    sequence(`${event.type} で保存後すぐ追記を送る`, [...saving, append, event, saved], {
      save: { ...update, version: 2 },
    }),
    sequence(
      `${event.type} で公開の応答を失ったら追記の保存を優先する`,
      [publish, append, event, lost],
      { state: { publishTrouble: { ...unknown, checking: false } }, save: update },
    ),
  ]),
  sequence('公開中に追記がなければ裏に回っても結果を確認する', [publish, hidden, lost], {
    state: { publishTrouble: unknown },
    save: { kind: 'check', id: 'n1' },
  }),
  sequence('結果が不明な公開は書き始めても確認を続ける', [publish, lost, edit], {
    state: { publishTrouble: unknown },
  }),
  sequence('拒否された公開は書き始めれば下ろす', [publish, refused, edit], {
    state: { publishTrouble: null },
  }),
  sequence(
    '保存の競合で自動送信を止める',
    [...saving, { type: 'conflicted', current: note(2, '他') }],
    { label: 'stopped', save: null },
  ),
  sequence('公開の競合でも選択を待つ', [publish, { type: 'conflicted', current: note(2, '他') }], {
    label: 'stopped',
    save: null,
  }),
  ...(
    [
      saved,
      { type: 'created', current: note(1, '甲') },
      { type: 'conflicted', current: note(2, '他') },
      lost,
    ] satisfies AutosaveEvent[]
  ).map((event) =>
    sequence(`送信していないときの ${event.type} は無視する`, [edit, event], {
      state: { draft: first, saved: start.saved, status: { kind: 'idle' } },
      save: null,
    }),
  ),
];
