/** 公開のときに送る内容、画面を離れるときの追記の保存、前の公開の応答が遅れたときの場面 */

import type { Audience } from '../audience';
import type { AutosaveEvent, PublishTarget } from '../autosave';
import { draft, note, type Scenario, start } from './autosave-scenario';

const readers = [{ id: 'b', handle: 'b', displayName: '乙', disabled: false }];
const restricted = { visibility: 'restricted' as const, readers };
const unlisted = { ...start.target, visibility: 'restricted' as const };
const shared = { ...start.target, ...restricted, publishedRevision: 1 };
const existing = {
  ...start,
  note: { ...note(3, '元'), id: 'n2', ...shared },
  target: shared,
};
const publish = {
  type: 'publish',
  confirmed: { draft: draft('元'), target: shared, audience: restricted },
} as const;
const request = { kind: 'publish', id: 'n2', version: 3, target: shared } as const;
const sent = draft('確定');
const more = draft('追記');
const leaving: AutosaveEvent[] = [
  { type: 'edited', draft: sent },
  { type: 'publish', confirmed: { draft: sent, target: start.target, audience: start.target } },
  { type: 'edited', draft: more },
  { type: 'hidden' },
  { type: 'saved', current: note(2, '確定') },
];
const published = {
  type: 'published',
  note: { ...note(2, '確定'), publishedRevision: 1, hasUnpublishedChanges: false },
} satisfies AutosaveEvent;
const late: AutosaveEvent[] = [
  { ...published, note: { ...published.note, id: 'n2' } },
  { type: 'targetChanged', current: { ...note(3, '別'), id: 'n2', visibility: 'private' } },
  { type: 'secretsFound', secrets: { findings: [], complete: false } },
];

const changes: [string, PublishTarget, Audience][] = [
  ['公開範囲だけを', start.target, { visibility: 'private', readers: [] }],
  ['読める人だけを', unlisted, restricted],
  ['公開範囲と読める人を', start.target, restricted],
];

export const requests: Scenario[] = [
  ...changes.map(
    ([what, target, audience]): Scenario => ({
      name: `初回の公開で${what}変更する場合は、確認前の公開先と一緒に送る`,
      initial: { ...start, note: { ...note(1, '元'), ...target }, target },
      events: [
        {
          type: 'publish',
          confirmed: { draft: draft('元'), target, audience },
        },
      ],
      expected: {
        state: { target, targetChanged: null },
        save: {
          kind: 'publish',
          id: 'n1',
          version: 1,
          target,
          audience,
          clearOutdated: undefined,
          confirmSecrets: undefined,
        },
      },
    }),
  ),
  {
    name: '同じ公開先なら変更を送らず、「情報が古い」の取り下げだけを送る',
    initial: existing,
    events: [{ ...publish, clearOutdated: true, expectedSuccessorId: 'previous' }],
    expected: {
      save: {
        ...request,
        audience: undefined,
        clearOutdated: true,
        expectedSuccessorId: 'previous',
        confirmSecrets: undefined,
      },
    },
  },
  {
    name: '公開中の版と変わらなければ新しい版を公開したと伝えない',
    initial: existing,
    events: [
      publish,
      { type: 'published', note: { ...existing.note, hasUnpublishedChanges: false } },
    ],
    expected: { state: { lastPublish: { kind: 'unchanged' }, target: shared }, save: null },
  },
  {
    name: '離れるときは確定した原稿を保存した版で公開する',
    initial: start,
    events: leaving,
    expected: {
      state: { saved: sent, draft: more },
      save: { kind: 'publish', id: 'n1', version: 2, target: start.target, audience: undefined },
    },
  },
  {
    name: '離れるときは公開が済んだら追記を下書きに送る',
    initial: start,
    events: [...leaving, published],
    expected: {
      state: { saved: sent, draft: more, lastPublish: { kind: 'published', revision: 1 } },
      save: { kind: 'update', id: 'n1', version: 2, draft: more },
    },
  },
  ...late.map(
    (event): Scenario => ({
      name: `下書きの保存中に前の公開の応答（${event.type}）が届いても保存を続ける`,
      initial: existing,
      events: [{ type: 'edited', draft: more }, { type: 'save' }, event],
      expected: {
        state: {
          status: { kind: 'saving', sent: more },
          note: { version: 3 },
          draft: more,
          target: shared,
          targetChanged: null,
          secretsFound: null,
          lastPublish: null,
        },
        save: null,
      },
    }),
  ),
  {
    name: '読み直した公開先と版が同じなら再確認を求めない',
    initial: existing,
    events: [
      { type: 'publicationSeen', current: { visibility: 'restricted', publishedRevision: 1 } },
    ],
    expected: { state: { targetChanged: null, target: shared }, save: null },
  },
  {
    name: '版だけ進んだときは読める人を保ったまま新しい版を示す',
    initial: existing,
    events: [
      { type: 'publicationSeen', current: { visibility: 'restricted', publishedRevision: 2 } },
    ],
    expected: {
      state: { targetChanged: { ...shared, publishedRevision: 2 }, target: shared },
      save: null,
    },
  },
  {
    name: '確かめ直す公開先がなければ確認を押しても元の公開先を保つ',
    initial: existing,
    events: [{ type: 'acceptTarget' }],
    expected: { state: { target: shared, targetChanged: null }, save: null },
  },
];
