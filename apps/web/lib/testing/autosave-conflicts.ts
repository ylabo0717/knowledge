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
const load: AutosaveEvent = { type: 'loadLatest', since: mine, current: latest };
const overwrite: AutosaveEvent = { type: 'overwrite' };
const sending = { kind: 'conflict', fork: { kind: 'sending', sent: mine } } as const;
const stored = { kind: 'conflict', fork: { kind: 'done', id: 'copy', draft: mine } } as const;
const shown: AutosaveEvent = { type: 'shownAgain', since: start.note, current: latest };
const waiting: AutosaveState = {
  ...start,
  draft: mine,
  status: { kind: 'beingEdited', current: other, takingOver: false, failure: null },
};

export const conflicts: Scenario[] = [
  {
    name: '別の画面で非公開にしたら手元の原稿も非公開で退避する',
    initial: {
      ...conflict,
      status: { kind: 'conflict', current: { ...other, visibility: 'private' }, fork: null },
    },
    events: [fork],
    expected: {
      state: { status: sending },
      save: { kind: 'fork', key: fork.key, draft: mine, visibility: 'private' },
    },
  },
  ...[fork, overwrite, load].map((event) => ({
    name: `退避の応答を待つ間は原稿を残して ${event.type} を止める`,
    initial: conflict,
    events: [fork, event],
    expected: { state: { draft: mine, status: sending }, save: null },
  })),
  {
    name: '退避できた原稿を二重に送らない',
    initial: conflict,
    events: [fork, forked, { type: 'fork', key: '二度目' }],
    expected: { state: { draft: mine, status: stored }, save: null },
  },
  {
    name: '退避の応答が途切れたら失敗を知らせて原稿を残す',
    initial: conflict,
    events: [fork, { type: 'forkFailed', message: '切断', unknown: true }],
    expected: {
      state: {
        draft: mine,
        status: { kind: 'conflict', fork: { kind: 'failed', message: '切断' } },
      },
      save: null,
    },
  },
  {
    name: '退避の応答を失ってから追記しても、同じ鍵で元の原稿を送り直す',
    initial: conflict,
    events: [
      fork,
      { type: 'forkFailed', message: '切断', unknown: true },
      { type: 'edited', draft: draft('追記') },
      { type: 'fork', key: '別の鍵' },
    ],
    expected: {
      state: { draft: draft('追記') },
      save: { kind: 'fork', key: fork.key, draft: mine },
    },
  },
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
    events: [{ type: 'takeOver' }],
    expected: {
      state: { draft: mine, status: { kind: 'beingEdited', takingOver: true } },
      save: { kind: 'takeOver', id: other.id },
    },
  },
  ...(
    [
      [shown],
      [{ type: 'takeOver' }, { type: 'tookOver', current: latest }],
    ] satisfies AutosaveEvent[][]
  ).map<Scenario>((events) => ({
    name: `ほかの人が書き終えたら手元と最新のどちらを残すか選ばせる（${events[0]?.type}）`,
    initial: waiting,
    events,
    expected: { state: { draft: mine, status: { kind: 'conflict', current: latest } }, save: null },
  })),
];
