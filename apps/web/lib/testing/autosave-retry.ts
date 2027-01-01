/** 新規作成、応答が届かなかったあとの再送、引き継ぎ中の読み直しの場面 */

import { draft, note, type Scenario, start } from './autosave-scenario';

// 作成前の状態をテストの外で作ると、作成時の誤りを検査できない。開くときの指定だけを渡す。
export type RetryScenario = Omit<Scenario, 'initial'> & {
  initial: Scenario['initial'] | { key: string; title: string; tags: string[] };
};

const fresh = { key: '新規', title: '題', tags: ['ひな形'] };
const opened = { ...draft(''), tags: ['ひな形'] };
const first = draft('初稿');
const more = draft('追記');
const edit = { type: 'edited', draft: first } as const;
const append = { type: 'edited', draft: more } as const;
const save = { type: 'save' } as const;
const lost = { type: 'failed', unknown: true, message: '応答なし' } as const;
const retry = [edit, save, lost, append, save];
const created = note(0, '初稿');
const arrived = note(2, '初稿');
const other = note(2, '他の人');
const publish = {
  type: 'publish',
  confirmed: { draft: more, target: start.target, audience: start.target },
} as const;
const conflict = { kind: 'conflict', current: other, fork: null } as const;
const waiting = { type: 'beingEdited', since: null, current: note(1, '元') } as const;
const takeOver = { type: 'takeOver', generation: 3 } as const;
const editor = { id: 'b', handle: 'b', displayName: '乙', disabled: false };
const failed = { type: 'takeOverFailed', message: '切断' } as const;

export const retries: RetryScenario[] = [
  {
    name: 'ひな形を開いただけなら入力を残して新しいノートを作らない',
    initial: fresh,
    events: [save],
    expected: {
      state: {
        saved: opened,
        draft: opened,
        note: { id: null, key: '新規', inDoubt: null },
        lastSavedAt: null,
        target: { visibility: 'public', readers: [], coEditors: [], publishedRevision: null },
      },
      label: null,
      confirmLeave: false,
      save: null,
    },
  },
  {
    name: '書き始めても全部消したら空のノートは作らない',
    initial: fresh,
    events: [edit, { type: 'edited', draft: { ...draft(''), title: '' } }, save],
    expected: { label: null, confirmLeave: false, save: null },
  },
  {
    name: '作成の応答を失って初期値に戻しても、作成済みの可能性があれば離れる前に確認する',
    initial: fresh,
    events: [edit, save, lost, { type: 'edited', draft: opened }],
    expected: { label: 'unsaved', confirmLeave: true },
  },
  {
    name: '作成の応答を失ったら追記は残し、同じ鍵で初稿だけを再送する',
    initial: fresh,
    events: retry,
    expected: {
      state: { draft: more, status: { kind: 'saving', flush: false } },
      save: { kind: 'create', key: '新規', draft: first },
    },
  },
  {
    name: '作成を確認してから離れるときの追記を同じノートの更新で送る',
    initial: fresh,
    events: [...retry, save, { type: 'created', current: created }],
    expected: {
      state: {
        saved: first,
        updatesInDoubt: [],
        draft: more,
        lastSavedAt: created.updatedAt,
        note: {
          id: 'n1',
          version: 0,
          visibility: 'public',
          createdByType: 'human',
          acceptsComments: true,
          hasUnpublishedChanges: true,
          updatedAt: created.updatedAt,
        },
      },
      save: { kind: 'update', id: 'n1', version: 0, draft: more },
    },
  },
  ...(['created', 'conflicted'] as const).map<RetryScenario>((type) => ({
    name: `作成の再送で別の原稿が返れば、作成先を示して追記を残す（${type}）`,
    initial: fresh,
    events: [...retry, { type, current: other }],
    expected: {
      state: { note: { id: 'n1', version: 2 }, status: conflict, draft: more },
      save: null,
      confirmLeave: true,
    },
  })),
  {
    name: '作成の応答で、関係が付いていたと分かったら、公開先に反映する',
    initial: fresh,
    events: [
      edit,
      save,
      {
        type: 'created',
        current: { ...created, relationIds: ['r1'], relationsChanged: true },
      },
    ],
    expected: {
      state: {
        note: { relationIds: ['r1'], relationsChanged: true },
        target: { relationIds: ['r1'], relationsChanged: true },
      },
    },
  },
  {
    name: '作成の応答が更新中にもう一度届いても追記を保存済みにしない',
    initial: fresh,
    events: [
      edit,
      save,
      { type: 'created', current: created },
      append,
      save,
      { type: 'created', current: created },
    ],
    expected: {
      state: { draft: more, saved: first, status: { kind: 'saving', sent: more } },
      save: null,
    },
  },
  {
    name: '新規作成を取り消したら応答を失っていても再送しない',
    initial: fresh,
    events: [edit, save, lost, { type: 'discard' }],
    expected: {
      state: { draft: opened, note: { id: null, inDoubt: null } },
      save: null,
      confirmLeave: false,
    },
  },
  {
    name: '再送の競合が自分の初稿なら確認した時刻を示して保存済みにする',
    initial: start,
    events: [edit, save, lost, save, { type: 'conflicted', current: arrived }],
    expected: {
      label: 'saved',
      state: { saved: first, updatesInDoubt: [], lastSavedAt: arrived.updatedAt },
      save: null,
    },
  },
  {
    name: '追記まで保存先と一致したら前の応答を失っていても送信を終える',
    initial: start,
    events: [...retry, { type: 'conflicted', current: note(3, '追記') }],
    expected: { label: 'saved', state: { saved: more, updatesInDoubt: [] }, save: null },
  },
  {
    name: '失った更新が次の版に届いていたら追記をその版に送る',
    initial: start,
    events: [...retry, { type: 'conflicted', current: arrived }],
    expected: {
      state: { saved: first, updatesInDoubt: [] },
      save: { kind: 'update', version: 2, draft: more },
    },
  },
  {
    name: '初稿と同じでも次の次の版なら他の編集を上書きしない',
    initial: start,
    events: [...retry, { type: 'conflicted', current: note(3, '初稿') }],
    expected: {
      state: {
        draft: more,
        note: { version: 1 },
        status: { kind: 'conflict', current: { version: 3 } },
      },
      save: null,
    },
  },
  // API は保存と同じ内容を返す契約。成功でも内容が違えば保存済みとしない画面側の備えも調べる。
  ...(['saved', 'conflicted'] as const).map<RetryScenario>((type) => ({
    name: `保存先の原稿が違えば自動公開を取り消し、手元の原稿を残す（${type}）`,
    initial: start,
    events: [...retry, publish, { type, current: other }],
    expected: {
      state: {
        draft: more,
        status: conflict,
        publishWanted: null,
        updatesInDoubt: [],
        note: { version: 1 },
      },
      save: null,
    },
  })),
  {
    name: '編集中の人がいたら、保存後に公開する予定を取り消して入力を残す',
    initial: start,
    events: [append, save, publish, waiting],
    expected: {
      state: { draft: more, publishWanted: null, status: { kind: 'beingEdited', failure: null } },
      save: null,
    },
  },
  {
    name: 'ほかの人の編集を反映してもこの画面の公開失敗の理由を残す',
    initial: { ...start, publishTrouble: { kind: 'failed', message: '権限なし' } },
    events: [{ ...waiting, since: start.note, current: other }],
    expected: {
      state: { draft: draft('他の人'), publishTrouble: { kind: 'failed', message: '権限なし' } },
    },
  },
  {
    name: 'ほかの人の編集を反映してもこの画面で公開した版を残す',
    initial: { ...start, lastPublish: { kind: 'published', revision: 1 } },
    events: [{ ...waiting, since: start.note, current: { ...other, publishedRevision: 1 } }],
    expected: {
      state: { draft: draft('他の人'), lastPublish: { kind: 'published', revision: 1 } },
    },
  },
  {
    name: '競合中にほかの人が編集していると分かっても残す原稿を選ばせる',
    initial: start,
    events: [
      edit,
      save,
      { type: 'conflicted', current: other },
      { ...waiting, since: start.note, current: other },
    ],
    expected: { state: { draft: first, status: conflict }, save: null },
  },
  {
    name: '引き継ぎ後に失敗の応答が遅れても保存中の招待を取り消さない',
    initial: start,
    events: [
      edit,
      save,
      waiting,
      takeOver,
      { type: 'tookOver', current: waiting.current },
      {
        type: 'coEditorsChanged',
        trashScope: 'a'.repeat(64),
        visibility: 'public',
        readers: [],
        coEditors: [editor],
      },
      failed,
      { type: 'saved', current: arrived },
    ],
    expected: {
      state: { saved: first, note: { coEditors: [editor] }, target: { coEditors: [editor] } },
      label: 'saved',
      save: null,
    },
  },
  {
    name: '引き継ぎ中に相手が書き足したら待ったまま相手の原稿だけを差し替える',
    initial: start,
    events: [edit, save, waiting, takeOver, { ...waiting, since: start.note, current: other }],
    expected: {
      state: { draft: first, status: { kind: 'beingEdited', takingOver: true, current: other } },
      save: null,
    },
  },
  {
    name: '引き継いだ版に初稿が届いていれば追記を送り、次の入力は通常の自動保存に戻す',
    initial: start,
    events: [...retry, waiting, takeOver, { type: 'tookOver', current: arrived }],
    expected: {
      state: { saved: first, status: { kind: 'saving', flush: false } },
      save: { kind: 'update', version: 2, draft: more },
    },
  },
  {
    name: '引き継ぎ中にもう一度押しても送らない',
    initial: start,
    events: [edit, save, waiting, takeOver, takeOver],
    expected: {
      state: { draft: first, status: { kind: 'beingEdited', takingOver: true } },
      save: null,
    },
  },
  {
    name: '引き継げなければ入力と理由を残して再試行を待つ',
    initial: start,
    events: [edit, save, waiting, takeOver, failed],
    expected: {
      state: { draft: first, status: { kind: 'beingEdited', takingOver: false, failure: '切断' } },
      save: null,
    },
  },
  {
    name: '引き継ぎを再試行したら前の失敗理由を下ろす',
    initial: start,
    events: [edit, save, waiting, takeOver, failed, takeOver],
    expected: {
      state: { status: { kind: 'beingEdited', takingOver: true, failure: null } },
      save: { kind: 'takeOver', generation: 3, id: 'n1' },
    },
  },
  {
    name: '同じ版で引き継いだら待っていた原稿をすぐ送る',
    initial: start,
    events: [edit, save, waiting, takeOver, { type: 'tookOver', current: waiting.current }],
    expected: {
      state: { draft: first, status: { kind: 'saving', flush: false } },
      save: { kind: 'update', version: 1, draft: first },
    },
  },
  {
    name: '入力がなければ引き継いだ先の版と保存日時を示す',
    initial: start,
    events: [
      { type: 'beingEdited', since: start.note, current: note(1, '元') },
      takeOver,
      { type: 'tookOver', current: other },
    ],
    expected: {
      state: {
        note: { version: 2 },
        status: { kind: 'idle' },
        draft: draft('他の人'),
        saved: draft('他の人'),
        lastSavedAt: other.updatedAt,
      },
      label: 'saved',
      save: null,
    },
  },
];
