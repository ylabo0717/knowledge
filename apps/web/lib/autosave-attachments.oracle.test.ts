/** 本文に入っていない添付が残っている間、画面の状態が「保存済み」にならないことを、保存の状態と添付の数の組み合わせで調べる */

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { type AutosaveState, shownStatus } from './autosave';
import { draft, note, start } from './testing/autosave-scenario';

const mine = draft('手元');
const current = note(2, 'ほかの人の原稿');
/** 原稿の状態と、添付がないときに出す保存の状態 */
const states: Record<string, { state: AutosaveState; alone: string | null }> = {
  保存した: { state: start, alone: 'saved' },
  書き足した: { state: { ...start, draft: mine }, alone: 'unsaved' },
  保存中: {
    state: { ...start, draft: mine, status: { kind: 'saving', sent: mine, flush: false } },
    alone: 'saving',
  },
  保存に失敗: {
    state: { ...start, draft: mine, status: { kind: 'error', message: '届かない' } },
    alone: 'failed',
  },
  食い違い: {
    state: { ...start, draft: mine, status: { kind: 'conflict', current, fork: null } },
    alone: 'stopped',
  },
  ほかの人が編集中: {
    state: {
      ...start,
      status: { kind: 'beingEdited', current, takingOver: false, failure: null },
    },
    alone: null,
  },
};
const LAW = '写真も済んだと読ませない';

oracleProperty({
  id: 'status-with-attachments',
  owns: ['lib/autosave.ts#shownStatus'],
  law: {
    statement:
      '「保存済み」と出すのは、本文を保存し、添付もすべて本文に入ったときだけ。文字が保存済みで、送れなかった添付があれば保存できていないと、送っている途中ならアップロード中だと出す。文字が保存済みでなければ、その状態を出す',
    authority:
      'issue #534 の完了条件「「保存済み」だけを見て写真も済んだと受け取れない表示にする」',
    limits: '原稿の状態 6 通りと、送っている途中・送れなかった添付がそれぞれ 0〜2 件',
  },
  histories: Object.keys(states).flatMap((name) =>
    [0, 1, 2].flatMap((uploading) => [0, 1, 2].map((failed) => ({ name, uploading, failed }))),
  ),
  label: ({ name, uploading, failed }) => `${name}・途中${uploading}・失敗${failed}`,
  model: ({ name, uploading, failed }) => {
    const alone = states[name]?.alone ?? null;
    if (alone !== 'saved') return alone;
    if (failed > 0) return 'attachmentFailed';
    return uploading > 0 ? 'attachmentUploading' : 'saved';
  },
  driver: ({ name, uploading, failed }, observe) => {
    try {
      observe('保存の状態', shownStatus(states[name]?.state ?? start, { uploading, failed }));
    } catch (error) {
      observe('保存の状態', String(error));
    }
  },
  check: (_, trace, expected) => differs('保存の状態', LAW, trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '写真が残っていても「保存済み」と出す',
      history: { enumerated: '保存した・途中0・失敗1' },
      law: LAW,
      corrupt: (trace) => trace.map((o) => ({ ...o, value: 'saved' })),
    },
  ],
});
