/** 公開先の再確認、秘密情報の警告、応答を失ったあとにどの版を公開済みと示せるかの場面 */

import type { AutosaveEvent, Publication } from '../autosave';
import { draft, note, type Scenario, start } from './autosave-scenario';

const confirmed = { draft: draft('元'), target: start.target, audience: start.target };
const publish = { type: 'publish', confirmed } satisfies AutosaveEvent;
const lost = { type: 'failed', message: '通信が切れた', unknown: true } satisfies AutosaveEvent;
const changed = { visibility: 'private', publishedRevision: 2 } as const;
const seen = { type: 'publicationSeen', current: changed } satisfies AutosaveEvent;
const published: Publication = {
  visibility: start.target.visibility,
  revision: 1,
  content: draft('元'),
  outdated: false,
};
const checked = { type: 'publicationChecked', published } satisfies AutosaveEvent;
const success = { kind: 'published', revision: 1 } as const;

const unreadable = { type: 'publicationCheckFailed' } as const;
const check = { type: 'checkPublication' } as const;
const retry = [publish, lost, unreadable, check];
const checking = {
  kind: 'unknown',
  checking: true,
  sent: draft('元'),
  audience: start.target,
  clearOutdated: false,
} as const;

const previous = { ...start.target, publishedRevision: 1 };

const blank = { ...draft(''), title: '' };

export const publications: Scenario[] = [
  {
    name: '空の原稿で確定し直しても前の公開結果を出さず、公開もしない',
    initial: { ...start, draft: blank, lastPublish: success },
    events: [{ ...publish, confirmed: { ...confirmed, draft: blank } }],
    expected: { state: { lastPublish: null, publishWanted: null }, save: null },
  },
  {
    name: '公開中にもう一度確定しても二重に送らない',
    initial: start,
    events: [publish, publish],
    expected: { state: { status: { kind: 'publishing' } }, save: null },
  },
  {
    name: '警告のない原稿に秘密情報の確認済みの印を付けない',
    initial: start,
    events: [{ ...publish, confirmSecrets: true }],
    expected: { save: { kind: 'publish', confirmSecrets: undefined } },
  },
  {
    name: '古いという表示を取り下げる公開は、表示が残っていれば成功と告げない',
    initial: start,
    events: [
      { ...publish, clearOutdated: true },
      lost,
      { ...checked, published: { ...published, outdated: true } },
    ],
    expected: { state: { lastPublish: null, publishTrouble: { kind: 'notPublished' } } },
  },
  // 関係だけを変えた公開は、公開中の版の中身が前と同じなので、版が進んだかで届いたかを決める
  ...[1, 2].map((revision): Scenario => {
    const target = {
      ...start.target,
      publishedRevision: 1,
      relationIds: ['r1'],
      relationsChanged: true,
    };
    const arrived = revision === 2;
    return {
      name: `関係だけを変えた公開の応答を失ったら、公開中の版が${arrived ? '進んでいれば公開したと告げる' : '前のままなら成功と告げない'}`,
      initial: { ...start, target },
      events: [
        { ...publish, confirmed: { ...confirmed, target } },
        lost,
        { ...checked, published: { ...published, revision } },
      ],
      expected: {
        state: arrived
          ? {
              lastPublish: { kind: 'published', revision: 2 },
              publishTrouble: null,
              target: { relationIds: ['r1'], relationsChanged: false },
              note: { hasUnpublishedChanges: false, relationsChanged: false },
            }
          : {
              lastPublish: null,
              publishTrouble: { kind: 'notPublished' },
              target: { relationsChanged: true },
              note: { hasUnpublishedChanges: true },
            },
      },
    };
  }),
  {
    name: '確認のあとに関係が付いていたと分かったら、確かめ直すまで送らない',
    initial: start,
    events: [
      publish,
      {
        type: 'targetChanged',
        current: { ...note(2, '元'), relationIds: ['r1'], relationsChanged: true },
      },
      publish,
    ],
    expected: {
      state: {
        targetChanged: { relationIds: ['r1'], relationsChanged: true },
        target: { relationIds: [], relationsChanged: false },
      },
      save: null,
    },
  },
  {
    name: '本文を保存した応答で、関係が付いていたと分かったら、公開先に反映する',
    initial: start,
    events: [
      { type: 'edited', draft: draft('追記') },
      { type: 'save' },
      {
        type: 'saved',
        current: { ...note(2, '追記'), relationIds: ['r1'], relationsChanged: true },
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
    name: '公開だけが拒否されたらその理由を示して自動では送り直さない',
    initial: start,
    events: [publish, { type: 'failed', unknown: false, message: '権限なし' }],
    expected: { state: { publishTrouble: { kind: 'failed', message: '権限なし' } }, save: null },
  },
  {
    name: '確認後に書き足していたら古い確定で公開しない',
    initial: start,
    events: [{ type: 'edited', draft: draft('追記') }, publish],
    expected: { state: { draft: draft('追記'), publishWanted: null }, save: null },
  },
  {
    name: 'ほかの画面で公開先が変わったら、古い公開先で送らない',
    initial: start,
    events: [seen, publish],
    expected: { state: { targetChanged: changed, target: start.target }, save: null },
  },
  {
    name: '公開先を確かめ直しても、もう一度確定するまでは送らない',
    initial: start,
    events: [seen, { type: 'acceptTarget' }],
    expected: { state: { target: changed, targetChanged: null }, save: null },
  },
  {
    name: '公開中に読み直した版で、送った公開の結果を先取りしない',
    initial: start,
    events: [publish, seen],
    expected: { state: { targetChanged: null, status: { kind: 'publishing' } }, save: null },
  },
  {
    name: '秘密情報の警告を確かめたら、送り直す公開に確認済みの印を付ける',
    initial: start,
    events: [
      publish,
      { type: 'secretsFound', secrets: { findings: [], complete: false } },
      { ...publish, confirmSecrets: true },
    ],
    expected: { state: { secretsFound: null }, save: { kind: 'publish', confirmSecrets: true } },
  },
  {
    name: '秘密情報の警告のあと、調べた内容（題・タグ・本文）でない絵文字だけを変えても、警告を残す',
    initial: start,
    events: [
      publish,
      { type: 'secretsFound', secrets: { findings: [], complete: false } },
      { type: 'edited', draft: { ...draft('元'), emoji: '📝' } },
    ],
    expected: {
      state: { secretsFound: { findings: [], complete: false } },
      save: null,
    },
  },
  ...[[], ['r1']].map(
    (relationIds): Scenario => ({
      name: `秘密情報の警告のあと、保存の応答で関係が${relationIds.length > 0 ? '変わっていたら警告を下ろす' : '同じなら警告を残す'}`,
      initial: start,
      events: [
        publish,
        { type: 'secretsFound', secrets: { findings: [], complete: false } },
        { type: 'edited', draft: { ...draft('元'), emoji: '📝' } },
        { type: 'save' },
        { type: 'saved', current: { ...note(2, '元'), emoji: '📝', relationIds } },
      ],
      expected: {
        state: { secretsFound: relationIds.length > 0 ? null : { findings: [], complete: false } },
        save: null,
      },
    }),
  ),
  ...[[], ['r1']].flatMap((relationIds) => {
    const secrets = { findings: [], complete: false };
    const arrives = (publishedRevision: number | null): AutosaveEvent => ({
      type: 'audienceChanged',
      version: 2,
      current: { ...note(2, '元'), relationIds, publishedRevision },
      trashScope: 'a'.repeat(64),
    });
    const accepted: [string, AutosaveEvent[]][] = [
      ['公開範囲を変えた応答', [arrives(null)]],
      ['公開中の版も替わっていて確かめ直した公開先', [arrives(2), { type: 'acceptTarget' }]],
    ];
    return accepted.map(
      ([way, events]): Scenario => ({
        name: `秘密情報の警告のあと、${way}で関係が${relationIds.length > 0 ? '変わっていたら警告を下ろす' : '同じなら警告を残す'}`,
        initial: { ...start, secretsFound: secrets },
        events,
        expected: {
          state: { target: { relationIds }, secretsFound: relationIds.length > 0 ? null : secrets },
          save: null,
        },
      }),
    );
  }),
  ...[{ ...draft('元'), title: '新題' }, { ...draft('元'), tags: ['新'] }, draft('追記')].map(
    (edited, index): Scenario => ({
      name: `秘密情報の警告のあと、${['題', 'タグ', '本文'][index]}を変えたら、調べ直すまで警告を下ろす`,
      initial: start,
      events: [
        publish,
        { type: 'secretsFound', secrets: { findings: [], complete: false } },
        { type: 'edited', draft: edited },
      ],
      expected: { state: { secretsFound: null }, save: null },
    }),
  ),
  {
    name: '公開を断られたあと、押し直したら前の失敗を下ろす',
    initial: start,
    events: [publish, { ...lost, unknown: false }, publish],
    expected: { state: { publishTrouble: null }, save: { kind: 'publish' } },
  },
  {
    name: '公開後は公開した版を表示し、次の確認でもその版を使う',
    initial: start,
    events: [
      publish,
      {
        type: 'published',
        note: { ...note(1, '元'), publishedRevision: 1, hasUnpublishedChanges: false },
      },
    ],
    expected: {
      state: {
        note: { publishedRevision: 1, hasUnpublishedChanges: false },
        target: { publishedRevision: 1 },
        lastPublish: success,
      },
    },
  },
  {
    name: '公開先の食い違いでは新しい公開先を示し、下書きの版は進めない',
    initial: start,
    events: [publish, { type: 'targetChanged', current: { ...note(4, '別の原稿'), ...changed } }],
    expected: {
      state: { targetChanged: changed, note: { version: 1 }, draft: draft('元') },
      save: null,
    },
  },
  {
    name: '公開の応答が途切れたら送った内容を残し、そのノートの公開状態だけを読む',
    initial: start,
    events: [publish, lost],
    expected: { state: { publishTrouble: checking }, save: { kind: 'check', id: 'n1' } },
  },
  {
    name: '公開状態を読めなかった後でも同じノートを確かめ直せる',
    initial: start,
    events: retry,
    expected: { state: { publishTrouble: checking }, save: { kind: 'check', id: 'n1' } },
  },
  {
    name: '確かめ直している途中でもう一度押しても二重に読まない',
    initial: start,
    events: [...retry, check],
    expected: { state: { publishTrouble: checking }, save: null },
  },
  {
    name: '確かめ直した後に届いた古い確認要求や失敗で成功を取り消さない',
    initial: start,
    events: [...retry, checked, unreadable, check],
    expected: { state: { lastPublish: success, publishTrouble: null }, save: null },
  },
  {
    name: '確かめ直しても別の原稿なら公開できたとせず今の公開先を示す',
    initial: start,
    events: [...retry, { ...checked, published: { ...published, content: draft('別の原稿') } }],
    expected: {
      state: {
        draft: draft('元'),
        lastPublish: null,
        publishTrouble: { kind: 'notPublished' },
        targetChanged: { visibility: 'public', publishedRevision: 1 },
      },
      save: null,
    },
  },
  {
    name: '送る前と同じ版に前の原稿が残っていれば、公開先の再確認は求めない',
    initial: { ...start, note: { ...note(1, '元'), publishedRevision: 1 }, target: previous },
    events: [
      { ...publish, confirmed: { ...confirmed, target: previous, audience: previous } },
      lost,
      { ...checked, published: { ...published, content: draft('前の原稿') } },
    ],
    expected: {
      state: { lastPublish: null, publishTrouble: { kind: 'notPublished' }, targetChanged: null },
      save: null,
    },
  },
  {
    name: '公開中の版がなければ公開できたとせず自動では送り直さない',
    initial: start,
    events: [...retry, { ...checked, published: null }],
    expected: {
      state: { lastPublish: null, publishTrouble: { kind: 'notPublished' }, targetChanged: null },
      save: null,
    },
  },
  {
    name: '確認中に見えた版が送った公開なら公開先の再確認を取り下げる',
    initial: start,
    events: [
      publish,
      lost,
      { ...seen, current: { visibility: 'public', publishedRevision: 1 } },
      checked,
    ],
    expected: { state: { lastPublish: success, targetChanged: null }, save: null },
  },
  {
    name: '古いという表示を取り下げていなければ、表示が残ったままでも公開成功になる',
    initial: start,
    events: [publish, lost, { ...checked, published: { ...published, outdated: true } }],
    expected: { state: { lastPublish: success, publishTrouble: null }, save: null },
  },
  {
    name: '公開した版も読めなければ結果が分からないまま確認を終える',
    initial: start,
    events: [publish, lost, unreadable],
    expected: {
      state: { publishTrouble: { kind: 'unknown', checking: false }, lastPublish: null },
      save: null,
    },
  },
  {
    name: '応答を失っても同じ原稿の公開を確かめられたら、AI の編集も含めて未公開の変更はない',
    initial: { ...start, note: { ...note(1, '元'), hasUnpublishedAgentEdits: true } },
    events: [publish, lost, checked],
    expected: {
      state: {
        note: {
          publishedRevision: 1,
          hasUnpublishedChanges: false,
          hasUnpublishedAgentEdits: false,
        },
        target: { publishedRevision: 1, visibility: published.visibility },
        publishTrouble: null,
        lastPublish: success,
      },
      save: null,
    },
  },
  {
    name: '同じ原稿でも確定した公開範囲と違えば、公開したと告げずに再確認を促す',
    initial: start,
    events: [
      publish,
      lost,
      { type: 'publicationChecked', published: { ...published, visibility: 'private' } },
    ],
    expected: {
      state: {
        targetChanged: { visibility: 'private', publishedRevision: 1 },
        publishTrouble: { kind: 'notPublished' },
        lastPublish: null,
      },
      save: null,
    },
  },
  // 確認中に追記が食い違って最新を読むと、公開のあとの AI の編集が下書きに入っていることがある
  ...[true, false].map(
    (byAgent): Scenario => ({
      name: `確認中に保存した追記は公開した版に含めない（AI の編集が${byAgent ? '残る' : 'ない'}）`,
      initial: { ...start, note: { ...note(1, '元'), hasUnpublishedAgentEdits: true } },
      events: [
        publish,
        lost,
        { type: 'edited', draft: draft('追記') },
        { type: 'save' },
        { type: 'saved', current: { ...note(2, '追記'), hasUnpublishedAgentEdits: byAgent } },
        checked,
      ],
      expected: {
        state: {
          saved: draft('追記'),
          note: {
            version: 2,
            publishedRevision: 1,
            hasUnpublishedChanges: true,
            hasUnpublishedAgentEdits: byAgent,
          },
          lastPublish: success,
        },
      },
    }),
  ),
];
