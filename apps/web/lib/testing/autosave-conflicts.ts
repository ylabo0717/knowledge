/** 食い違った原稿の退避、上書き、読み込み中の追記、編集の引き継ぎの場面 */

import type { AutosaveEvent, AutosaveState } from '../autosave';
import { draft, note, type Scenario, start } from './autosave-scenario';

const mine = draft('手元');
const other = note(2, '別の画面');
const latest = note(3, '最新');
const conflict: AutosaveState = {
  ...start,
  draft: mine,
  status: { kind: 'conflict', current: other, fork: null },
};
const fork: AutosaveEvent = { type: 'fork', key: '別の下書き' };
const forked: AutosaveEvent = { type: 'forked', current: { ...note(1, '手元'), id: 'copy' } };
const lost: AutosaveEvent = { type: 'forkFailed', message: '切断', unknown: true };
const denied: AutosaveEvent = {
  type: 'forkFailed',
  message: 'ログインしてください',
  unknown: false,
  loginRequired: true,
};
const append: AutosaveEvent = { type: 'edited', draft: draft('追記') };
const retry: AutosaveEvent = { type: 'fork', key: '別の鍵' };
const again: AutosaveEvent = { type: 'fork', key: '新しい鍵' };
const changed: AutosaveEvent = { type: 'forked', current: { ...note(2, '別の内容'), id: 'copy' } };
const oldReply: AutosaveEvent = { type: 'forked', current: { ...latest, id: 'old-copy' } };
const load: AutosaveEvent = { type: 'loadLatest', since: mine, current: latest };
/** 食い違いのあいだに、公開範囲のダイアログで非公開にした */
const hide: AutosaveEvent = {
  type: 'audienceChanged',
  version: 1,
  trashScope: 'a'.repeat(64),
  current: { ...start.target, visibility: 'private' },
};
const overwrite: AutosaveEvent = { type: 'overwrite' };
const sending = {
  kind: 'conflict',
  fork: { kind: 'sending', sent: mine, creation: { key: fork.key } },
} as const;
const stored = { kind: 'conflict', fork: { kind: 'done', id: 'copy', draft: mine } } as const;
const shown: AutosaveEvent = { type: 'shownAgain', since: start.note, current: latest };
const waiting: AutosaveState = {
  ...start,
  draft: mine,
  status: { kind: 'beingEdited', current: other, takingOver: false, failure: null },
};

// 食い違った下書きには、ほかで付けた関係もある。題と本文が公開中の版と同じでも、その関係を確認に出して公開できる
const related = { relationIds: ['r1'], relationsChanged: true };
const elsewhere = { ...latest, ...related };

export const conflicts: Scenario[] = [
  ...[{ ...load, current: elsewhere }, overwrite].map(
    (event): Scenario => ({
      name: `${event.type} で下書きを選んだら、付いていた関係も公開の確認に出す`,
      initial: { ...conflict, status: { kind: 'conflict', current: elsewhere, fork: null } },
      events: [event],
      expected: { state: { note: related, target: related } },
    }),
  ),
  {
    name: '前の保存が届いていたと分かったら、そのあとに付いた関係も公開の確認に出す',
    initial: { ...start, draft: mine },
    events: [{ type: 'save' }, { type: 'conflicted', current: { ...note(3, '手元'), ...related } }],
    expected: { state: { draft: mine, note: related, target: related } },
  },
  {
    name: '別の画面で非公開にしたら手元の原稿も非公開で退避する',
    initial: {
      ...conflict,
      status: { kind: 'conflict', current: { ...other, visibility: 'private' }, fork: null },
    },
    events: [fork],
    expected: {
      state: { status: sending },
      save: {
        kind: 'fork',
        key: fork.key,
        draft: mine,
        visibility: 'private',
        sourceId: other.id,
      },
    },
  },
  ...[retry, overwrite, load].map((event) => ({
    name: `退避の応答を待つ間は原稿を残して ${event.type} を止める`,
    initial: conflict,
    events: [fork, event],
    expected: { state: { draft: mine, status: sending }, save: null },
  })),
  {
    name: '退避できた原稿を二重に送らない',
    initial: conflict,
    events: [fork, forked, retry],
    expected: { state: { draft: mine, status: stored }, save: null },
  },
  {
    name: '退避の応答が途切れたら失敗を知らせて原稿を残す',
    initial: conflict,
    events: [fork, lost],
    expected: {
      state: {
        draft: mine,
        status: {
          kind: 'conflict',
          fork: { kind: 'failed', message: '切断', creation: { key: fork.key, inDoubt: mine } },
        },
      },
      save: null,
    },
  },
  {
    name: '退避の応答を失ってから追記しても、同じ鍵で元の原稿を送り直す',
    initial: conflict,
    events: [fork, lost, append, retry],
    expected: {
      state: { draft: append.draft },
      save: { kind: 'fork', key: fork.key, draft: mine },
    },
  },
  {
    name: 'ログインが切れて退避を断られたら、再ログインを求めて原稿を残す',
    initial: conflict,
    events: [fork, denied],
    expected: {
      state: {
        draft: mine,
        status: {
          kind: 'conflict',
          fork: { kind: 'failed', loginRequired: true, creation: { key: fork.key, inDoubt: null } },
        },
      },
      save: null,
    },
  },
  ...[
    { reply: '失って', event: lost, visibility: 'public' as const },
    { reply: '断られて', event: denied, visibility: 'private' as const },
  ].map(({ reply, event, visibility }) => ({
    name: `退避を${reply}から非公開に変えて送り直すと、公開範囲は ${visibility} になる`,
    initial: conflict,
    events: [fork, event, hide, retry],
    expected: { save: { kind: 'fork', key: fork.key, draft: mine, visibility } } as const,
  })),
  {
    name: '断られた退避は同じ鍵で追記後の原稿を送る',
    initial: conflict,
    events: [fork, denied, append, retry],
    expected: { save: { kind: 'fork', key: fork.key, draft: append.draft } },
  },
  {
    name: '退避の結果が分からないまま再送を断られても、追記前の原稿を同じ鍵で送る',
    initial: conflict,
    events: [fork, lost, retry, denied, append, again],
    expected: {
      state: { draft: append.draft },
      save: { kind: 'fork', key: fork.key, draft: mine },
    },
  },
  {
    name: '送り直した原稿を残せたあと、追記した分は新しい鍵で退避する',
    initial: conflict,
    events: [fork, lost, append, retry, forked, again],
    expected: { save: { kind: 'fork', key: again.key, draft: append.draft } },
  },
  {
    name: '送り直した退避先が書き換わっていれば、残せたことにせず原稿と退避先を示す',
    initial: conflict,
    events: [fork, lost, retry, changed],
    expected: {
      state: { draft: mine, status: { kind: 'conflict', fork: { kind: 'changed', id: 'copy' } } },
      confirmLeave: true,
      save: null,
    },
  },
  {
    name: '書き換わった退避先には送らず、新しい鍵で手元の原稿を残す',
    initial: conflict,
    events: [fork, lost, retry, changed, again],
    expected: { save: { kind: 'fork', key: again.key, draft: mine } },
  },
  ...[fork, oldReply, lost].map<Scenario>((event) => ({
    name: `競合を解いたあとに届いた ${event.type} で読み込んだ原稿を変えない`,
    initial: conflict,
    events: [load, event],
    expected: { state: { draft: draft('最新'), status: { kind: 'idle' } }, save: null },
  })),
  ...[oldReply, lost].flatMap<Scenario>((event) => [
    {
      name: `まだ退避を送っていなければ ${event.type} を無視する`,
      initial: conflict,
      events: [event],
      expected: { state: { draft: mine, status: conflict.status }, save: null },
    },
    {
      name: `退避が終わってから届いた ${event.type} で退避先を変えない`,
      initial: conflict,
      events: [fork, forked, event],
      expected: { state: { draft: mine, status: stored }, save: null },
    },
  ]),
  {
    name: '上書きには競合先の版番号と手元の原稿を使う',
    initial: conflict,
    events: [overwrite],
    expected: {
      state: { status: { kind: 'saving' }, saved: draft('別の画面') },
      save: { kind: 'update', id: other.id, version: 2, draft: mine },
    },
  },
  {
    name: '読み込み中に追記したら原稿を残して最新との差をもう一度示す',
    initial: conflict,
    events: [{ type: 'edited', draft: draft('追記') }, load],
    expected: {
      state: { draft: draft('追記'), status: { kind: 'conflict', current: latest } },
      save: null,
    },
  },
  {
    name: '最新を選ぶと本文と版番号をそろえ、前の原稿の警告を下ろす',
    initial: { ...conflict, secretsFound: { findings: [], complete: false } },
    events: [load],
    expected: {
      state: {
        note: { version: 3 },
        saved: draft('最新'),
        draft: draft('最新'),
        status: { kind: 'idle' },
        publishWanted: null,
        secretsFound: null,
      },
      save: null,
    },
  },
  {
    name: '保存済みの画面に戻ったら最新を映す',
    initial: start,
    events: [shown],
    expected: {
      state: { note: { version: 3 }, draft: draft('最新'), status: { kind: 'idle' } },
      save: null,
    },
  },
  {
    name: '競合中に画面に戻ったら比較する相手だけを最新にする',
    initial: conflict,
    events: [shown],
    expected: { state: { draft: mine, status: { kind: 'conflict', current: latest } }, save: null },
  },
  {
    name: '同じ版の読み直しで競合相手の公開状態を巻き戻さない',
    initial: {
      ...conflict,
      status: { kind: 'conflict', current: { ...other, publishedRevision: 1 }, fork: null },
    },
    events: [{ ...shown, current: other }],
    expected: {
      state: { draft: mine, status: { kind: 'conflict', current: { publishedRevision: 1 } } },
      save: null,
    },
  },
  {
    name: '読み始めた版が同じなら別の人が編集中だと知らせる',
    initial: start,
    events: [{ type: 'beingEdited', since: start.note, current: other }],
    expected: {
      state: { status: { kind: 'beingEdited', takingOver: false, current: other } },
      save: null,
    },
  },
  {
    name: '引き継ぎを要求しても完了まで手元の原稿を送らない',
    initial: waiting,
    events: [{ type: 'takeOver', generation: 3 }],
    expected: {
      state: { draft: mine, status: { kind: 'beingEdited', takingOver: true } },
      save: { kind: 'takeOver', generation: 3, id: other.id },
    },
  },
  ...(
    [
      [shown],
      [
        { type: 'takeOver', generation: 3 },
        { type: 'tookOver', current: latest },
      ],
    ] satisfies AutosaveEvent[][]
  ).map<Scenario>((events) => ({
    name: `ほかの人が書き終えたら手元と最新のどちらを残すか選ばせる（${events[0]?.type}）`,
    initial: waiting,
    events,
    expected: { state: { draft: mine, status: { kind: 'conflict', current: latest } }, save: null },
  })),
];
