/** 添付や未保存の編集があるときのログアウトを調べる */

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { type AutosaveState, keptAfter, logoutStep, waitingToSave } from './autosave';
import { draft, note, start } from './testing/autosave-scenario';

const mine = draft('手元');
const current = note(2, 'ほかの人の原稿');
const other = { kind: 'beingEdited', current, takingOver: false, failure: null } as const;
const empty = { ...draft(''), title: '' };
const fresh = {
  ...start,
  note: { id: null, key: '作成', inDoubt: null },
  draft: empty,
  saved: empty,
  lastSavedAt: null,
} satisfies AutosaveState;

// kept は未保存の入力を画面に戻らず処理できるか。送信中や保存待ちでも true なので、ログアウトの可否は別に確かめる。
const cases: {
  name: string;
  state: AutosaveState;
  step: ReturnType<typeof logoutStep>;
  kept: boolean;
}[] = [
  { name: '保存済み', state: start, step: 'done', kept: true },
  { name: '新規で未入力', state: fresh, step: 'done', kept: true },
  {
    name: '作成の応答を失い入力を消した',
    state: { ...fresh, note: { ...fresh.note, inDoubt: mine } },
    step: 'save',
    kept: true,
  },
  { name: '保存できたが追記がある', state: { ...start, draft: mine }, step: 'save', kept: true },
  {
    name: '更新の応答を失い元に戻した',
    state: { ...start, updatesInDoubt: [mine] },
    step: 'save',
    kept: true,
  },
  {
    name: '保存中',
    state: { ...start, draft: mine, status: { kind: 'saving', sent: mine, flush: false } },
    step: 'wait',
    kept: true,
  },
  {
    name: '公開中',
    state: {
      ...start,
      status: {
        kind: 'publishing',
        target: start.target,
        audience: start.target,
        flush: false,
        clearOutdated: false,
      },
    },
    step: 'wait',
    kept: true,
  },
  {
    name: '公開だけ失敗',
    state: { ...start, publishTrouble: { kind: 'failed', message: '公開できない' } },
    step: 'done',
    kept: true,
  },
  {
    name: '保存失敗',
    state: { ...start, draft: mine, status: { kind: 'error', message: '保存できない' } },
    step: 'retry',
    kept: false,
  },
  {
    name: '競合',
    state: { ...start, draft: mine, status: { kind: 'conflict', current, fork: null } },
    step: 'refuse',
    kept: false,
  },
  {
    name: 'ほかの人が編集中で手元に変更なし',
    state: { ...start, status: { ...other, current: note(1, '元') } },
    step: 'done',
    kept: true,
  },
  {
    name: 'ほかの人が編集中で手元に変更あり',
    state: { ...start, draft: mine, status: other },
    step: 'refuse',
    kept: false,
  },
];

// 添付の失敗と送信中は同時に起こる。保存をやり直したあとも含め、すべての組み合わせで調べる。
const histories = cases.flatMap((row) =>
  [false, true].flatMap((retried) =>
    [0, 1].flatMap((uploading) =>
      [0, 1].map((failed) => ({ ...row, retried, attachments: { uploading, failed } })),
    ),
  ),
);

const checkpoint = 'ログアウト前';
oracleProperty({
  id: 'autosave-logout',
  owns: [
    'lib/autosave.ts#logoutStep',
    'lib/autosave.ts#keptAfter',
    'lib/autosave.ts#waitingToSave',
  ],
  law: {
    statement:
      '添付を待ってから原稿を保存し、再試行は一度に限る。原稿や添付の失敗を残してログアウトしない。',
    authority:
      'autosave.test.ts のログアウトの前の保存と、editor-session.test.ts の添付を待つ例、autosave.ts の logoutStep のコメント',
    limits:
      '列挙した編集状態と送信中・失敗した添付の有無、再試行の前後。通信や画面遷移は含めない。',
  },
  histories,
  label: ({ name, retried, attachments }) =>
    `${name}、送信中${attachments.uploading}件、失敗${attachments.failed}件、${retried ? '再試行後' : '初回'}`,
  model: ({ step, kept, retried, attachments }) => {
    // 送信中の添付は本文に入るまで待つ。失敗した添付だけなら本文の保存を先に済ませる。
    let next = step;
    if (step === 'done' && attachments.failed) next = 'refuse';
    if (step === 'retry' && retried) next = 'refuse';
    if (attachments.uploading) next = 'wait';
    return { next, kept, waiting: step === 'save' };
  },
  driver: ({ state, retried, attachments }, observe) => {
    let result: unknown;
    try {
      result = {
        next: logoutStep(state, attachments, retried),
        kept: keptAfter(state),
        waiting: waitingToSave(state),
      };
    } catch (error) {
      result = { threw: String(error) };
    }
    observe(checkpoint, result);
  },
  check: (_, trace, expected) =>
    differs(checkpoint, '保存の判断', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '添付が失敗していてもログアウトする',
      history: { enumerated: '保存済み、送信中0件、失敗1件、初回' },
      law: '保存の判断',
      corrupt: () => [{ checkpoint, value: { next: 'done', kept: true, waiting: false } }],
    },
  ],
});
