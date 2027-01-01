/** 公開の確認を開けるか・確定できるか、秘密情報の警告、公開先が変わったときに古い確認を通さないことを、保存の状態との組み合わせで調べる */

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import type { SecretScan } from './api';
import {
  type AutosaveState,
  canOpenPublish,
  canPublish,
  confirmationOf,
  confirms,
  newAutosave,
  type PublishTarget,
  publishWaitReason,
  secretsToConfirm,
} from './autosave';
import { draft, note, start } from './testing/autosave-scenario';

const words = wordsIn('Publish');
const secondReader = { id: 'a', handle: 'a', displayName: '甲', disabled: false };
const reader = { id: 'b', handle: 'b', displayName: '乙', disabled: false };
const editor = { id: 'c', handle: 'c', displayName: '丙', disabled: false };
const secondEditor = { id: 'd', handle: 'd', displayName: '丁', disabled: false };
const replacement = { id: 'e', handle: 'e', displayName: '戊', disabled: false };
const shared: PublishTarget = {
  visibility: 'restricted',
  readers: [reader, secondReader],
  coEditors: [editor, secondEditor],
  publishedRevision: 1,
  relationIds: ['r1', 'r2'],
  relationsChanged: true,
};
const saving = { kind: 'saving', sent: draft('追記'), flush: false } as const;
const fresh = newAutosave('k', '未作成');
const unchanged: AutosaveState = {
  ...start,
  note: { ...note(1, '元'), publishedRevision: 1, hasUnpublishedChanges: false },
  target: { ...start.target, publishedRevision: 1 },
};

// 添付がないときの操作を先に決める。確認を開けても、作成や公開先の再確認を待つ間は確定できない。
const buttons: [string, AutosaveState, '空白' | '不可' | '確認' | '確定'][] = [
  ['タグだけ', { ...start, draft: { ...draft(' \n'), title: '　', tags: ['tag'] } }, '空白'],
  ['リンクを開いた直後', fresh, '不可'],
  ['作成前の本文のみ', { ...fresh, draft: { ...draft('本文'), title: '' } }, '確認'],
  ['題だけ', { ...start, draft: draft('') }, '確定'],
  ['保存済みの下書き', start, '確定'],
  ['公開済みのまま', unchanged, '不可'],
  ['公開後の入力', { ...unchanged, draft: draft('追記') }, '確定'],
  ['保存中に元に戻した', { ...unchanged, status: saving }, '確定'],
  ['公開先の変更', { ...start, targetChanged: shared }, '確認'],
  [
    '公開のための保存中',
    {
      ...start,
      draft: saving.sent,
      status: saving,
      publishWanted: {
        draft: saving.sent,
        target: start.target,
        audience: start.target,
        confirmSecrets: false,
        clearOutdated: false,
      },
    },
    '不可',
  ],
  [
    '公開中',
    {
      ...start,
      status: {
        kind: 'publishing',
        target: start.target,
        audience: start.target,
        flush: false,
        clearOutdated: false,
      },
    },
    '不可',
  ],
  ['競合', { ...start, status: { kind: 'conflict', current: note(2, '他'), fork: null } }, '不可'],
  [
    '他人が編集中',
    {
      ...start,
      status: { kind: 'beingEdited', current: note(2, '他'), takingOver: false, failure: null },
    },
    '不可',
  ],
];

const attachments = [
  { uploading: 0, failed: 0, wait: null },
  { uploading: 1, failed: 0, wait: words('wait.uploading', { uploading: 1 }) },
  // 送れなかった添付のわけは、ボタンの下に出し続ける（failed-attachment.oracle.test.tsx）
  { uploading: 0, failed: 1, wait: null },
  { uploading: 2, failed: 1, wait: null },
];

oracleProperty({
  id: 'publish-buttons',
  owns: [
    'lib/autosave.ts#canOpenPublish',
    'lib/autosave.ts#canPublish',
    'lib/autosave.ts#publishWaitReason',
    'lib/autosave.ts#openable',
    'lib/autosave.ts#hasUnpublished',
    'lib/autosave.ts#blocksPublish',
    'lib/autosave.ts#isBlank',
  ],
  law: {
    statement: '原稿の状態と添付の残りに応じて、公開の確認と確定を許し、待つ理由を示す',
    authority: 'autosave.test.ts の公開の確認と確定の条件',
    limits: '列挙した編集状態と添付の組み合わせ。ボタンの描画は含めない。',
  },
  histories: buttons.flatMap(([name, state, mode]) =>
    attachments.map(({ uploading, failed, wait }) => ({
      name: `${name}（送信中${uploading}、失敗${failed}）`,
      state,
      mode,
      uploading,
      failed,
      wait,
    })),
  ),
  label: ({ name }) => name,
  model: ({ mode, uploading, failed, wait }) => {
    if (failed > 0) return [false, false, null];
    if (mode === '空白') return [false, false, words('wait.blank')];
    if (mode === '不可') return [false, false, null];
    if (uploading > 0) return [false, false, wait];
    return [true, mode === '確定', null];
  },
  driver: ({ state, uploading, failed }, observe) => {
    const pending = { uploading, failed };
    try {
      observe('公開', [
        canOpenPublish(state, pending),
        canPublish(state, pending),
        publishWaitReason(state, pending, words),
      ]);
    } catch (error) {
      observe('公開', { threw: String(error) });
    }
  },
  check: (_, trace, expected) => differs('公開', 'ボタン', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '変更前の公開先でも確定できる',
      history: { enumerated: '公開先の変更（送信中0、失敗0）' },
      law: 'ボタン',
      corrupt: () => [{ checkpoint: '公開', value: [true, true, null] }],
    },
  ],
});

const warning = {
  findings: [
    {
      ruleId: 'sample',
      description: '鍵',
      place: 'body' as const,
      revision: null,
      line: 1,
      excerpt: '***',
    },
  ],
  complete: true,
};
const incomplete = { findings: [], complete: false };
const warned: AutosaveState = { ...start, note: { ...note(1, '元'), secrets: warning } };
const scans: [string, AutosaveState, SecretScan | null][] = [
  ['警告なし', start, null],
  ['未作成', fresh, null],
  ['保存した内容で検出', warned, warning],
  ['題のみの変更', { ...warned, draft: { ...draft('元'), title: '新題' } }, null],
  ['タグのみの変更', { ...warned, draft: { ...draft('元'), tags: ['新'] } }, null],
  ['絵文字のみの変更', { ...warned, draft: { ...draft('元'), emoji: '📝' } }, warning],
  ['AI 生成の印のみの変更', { ...warned, draft: { ...draft('元'), aiGenerated: true } }, warning],
  ['本文の変更', { ...warned, draft: draft('追記') }, null],
  ['保存結果が不明', { ...warned, updatesInDoubt: [draft('別')] }, null],
  ['調べきれなかった', { ...start, note: { ...note(1, '元'), secrets: incomplete } }, incomplete],
  ['公開時の結果を優先', { ...warned, secretsFound: incomplete }, incomplete],
];

oracleProperty({
  id: 'publish-secrets',
  owns: ['lib/autosave.ts#secretsToConfirm', 'lib/autosave.ts#hasSecretWarning'],
  law: {
    statement: '今の題・タグ・本文を検査した警告だけを見せ、公開を止めた警告を優先する',
    authority: 'autosave.test.ts の確認で見せる秘密情報',
    limits: '画面に返す検査結果まで。検出器の精度は対象外。',
  },
  histories: scans.map(([name, state, expected]) => ({ name, state, expected })),
  label: ({ name }) => name,
  model: ({ expected }) => expected,
  driver: ({ state }, observe) => {
    try {
      observe('確認', secretsToConfirm(state));
    } catch (error) {
      observe('確認', { threw: String(error) });
    }
  },
  check: (_, trace, expected) => differs('確認', '警告', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '検査が完了していないのに警告を消す',
      history: { enumerated: '調べきれなかった' },
      law: '警告',
      corrupt: () => [{ checkpoint: '確認', value: null }],
    },
  ],
});

const open: PublishTarget = { ...shared, visibility: 'public', readers: [], coEditors: [] };
const expectedConfirmation = (before: PublishTarget) => ({
  draft: draft('元'),
  target: before,
  audience: { visibility: before.visibility, readers: before.readers },
});

const targets: [name: string, target: PublishTarget, same: boolean, before?: PublishTarget][] = [
  ['同じ公開先', shared, true],
  [
    '順序と表示名だけ変更',
    { ...shared, readers: [secondReader, { ...reader, displayName: '丙' }] },
    true,
  ],
  ['読める人を削除', { ...shared, readers: [reader] }, false],
  [
    '共同編集者の順序と表示名だけ変更',
    { ...shared, coEditors: [secondEditor, { ...editor, displayName: '戊' }] },
    true,
  ],
  ['共同編集者を追加', { ...shared, coEditors: [editor, secondEditor, replacement] }, false],
  ['共同編集者を交代', { ...shared, coEditors: [editor, replacement] }, false],
  ['読める人を交代', { ...shared, readers: [reader, replacement] }, false],
  ['版だけ変更', { ...shared, publishedRevision: 2 }, false],
  ['公開先が公開のまま', open, true, open],
  ['公開範囲だけ非公開に変更', { ...open, visibility: 'private' }, false, open],
  ['関係を追加', { ...shared, relationIds: ['r1', 'r2', 'r3'] }, false],
  ['関係を削除', { ...shared, relationIds: ['r1'] }, false],
  ['関係を付け替え', { ...shared, relationIds: ['r1', 'r3'] }, false],
  ['公開範囲を変更', { ...shared, visibility: 'public', readers: [] }, false],
];
oracleProperty({
  id: 'publish-confirmation',
  owns: [
    'lib/autosave.ts#confirmationOf',
    'lib/autosave.ts#confirms',
    'lib/autosave.ts#sameTarget',
    'lib/autosave.ts#sameSeen',
    'lib/autosave.ts#sameRelationIds',
  ],
  law: {
    statement:
      '画面で確かめた原稿と公開先（付いている関係も）を記録し、どちらかが変わったら古い確認を使わない',
    authority: 'autosave.ts の Confirmation と audience.ts の peopleKey',
    limits: '公開範囲を選び直さず確定する場合。サーバーの権限検査は含めない。',
  },
  histories: targets.flatMap(([name, target, same, before = shared]) =>
    [true, false].map((edited) => ({
      name: `${name}・${edited ? '追記あり' : '追記なし'}`,
      before,
      target,
      same,
      edited,
    })),
  ),
  label: ({ name }) => name,
  model: ({ before, same, edited }) => ({
    confirmed: expectedConfirmation(before),
    valid: same && !edited,
  }),
  driver: ({ before, target, edited }, observe) => {
    try {
      const confirmed = confirmationOf({ ...start, target: before });
      const valid = confirms({ ...start, target, draft: draft(edited ? '追記' : '元') }, confirmed);
      // 公開と同時に変える audience は、公開先のうち範囲と読める人だけを約束する。
      const { visibility, readers } = confirmed.audience;
      observe('確定', {
        confirmed: {
          draft: confirmed.draft,
          target: confirmed.target,
          audience: { visibility, readers },
        },
        valid,
      });
    } catch (error) {
      observe('確定', { threw: String(error) });
    }
  },
  check: (_, trace, expected) => differs('確定', '公開先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読める人の変更を見逃す',
      history: { enumerated: '読める人を削除・追記なし' },
      law: '公開先',
      corrupt: () => [
        {
          checkpoint: '確定',
          value: {
            confirmed: expectedConfirmation(shared),
            valid: true,
          },
        },
      ],
    },
  ],
});
