/** 操作ごとに、操作後の状態と次に送る要求を照合する。場面（開始時の状態、操作列、最後に期待する項目）は testing/autosave-*.ts に置く */

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  additionFailed,
  confirmLeave,
  newAutosave,
  removalFailed,
  statusLabel,
  transition,
} from './autosave';
import { conflicts } from './testing/autosave-conflicts';
import { publications } from './testing/autosave-publication';
import { requests } from './testing/autosave-requests';
import { type RetryScenario, retries } from './testing/autosave-retry';
import { saves } from './testing/autosave-saves';

const checkpoint = '操作後';

// 指定した項目だけを観測する。配列は件数と順序も含めて比べる。
function select(actual: unknown, expected: unknown): unknown {
  if (!actual || !expected || typeof actual !== 'object' || typeof expected !== 'object')
    return actual;
  if (Array.isArray(expected)) return actual;
  return Object.fromEntries(
    Object.entries(expected).map(([key, value]) => [key, select(Reflect.get(actual, key), value)]),
  );
}

function run({ initial, events, attachments, expected }: RetryScenario) {
  let result: ReturnType<typeof transition> = {
    state: 'key' in initial ? newAutosave(initial.key, initial.title, initial.tags) : initial,
    save: null,
  };
  for (const event of events) result = transition(result.state, event);
  return select(
    {
      ...result,
      label: statusLabel(result.state),
      removalFailed: removalFailed(result.state),
      additionFailed: additionFailed(result.state),
      confirmLeave: confirmLeave(result.state, attachments ?? { uploading: 0, failed: 0 }),
    },
    expected,
  );
}

oracleProperty({
  id: 'autosave-actions',
  owns: [
    'lib/autosave.ts#transition',
    'lib/autosave.ts#statusLabel',
    'lib/autosave.ts#confirmLeave',
    'lib/autosave.ts#removalFailed',
    'lib/autosave.ts#additionFailed',
    'lib/autosave.ts#canChangeRelations',
    'lib/autosave.ts#changeRelations',
    'lib/autosave.ts#stillAttached',
    'lib/autosave.ts#pointingTo',
    'lib/autosave.ts#newAutosave',
    'lib/autosave.ts#unsaved',
    'lib/autosave.ts#refOf',
    'lib/autosave.ts#sendSave',
    'lib/autosave.ts#startSave',
    'lib/autosave.ts#publishResultOf',
    'lib/autosave.ts#withSeen',
    'lib/autosave.ts#afterCreateFailed',
    'lib/autosave.ts#contentToCreate',
    'lib/autosave.ts#conflictWith',
    'lib/autosave.ts#reconcile',
    'lib/autosave.ts#follow',
    'lib/autosave.ts#resumeEditing',
  ],
  law: {
    statement: '各操作のあとに原稿、表示、次に送る要求が利用者の選択と一致する',
    authority: 'autosave.ts の操作ごとの約束と autosave.test.ts',
    limits: '列挙した操作列の最後の手で指定した項目。サーバーと画面部品は含まない。',
  },
  histories: [...saves, ...conflicts, ...publications, ...requests, ...retries],
  label: ({ name }) => name,
  model: ({ expected }) => expected,
  driver: (scenario, observe) => {
    let result: unknown;
    try {
      result = run(scenario);
    } catch (error) {
      result = { threw: String(error) };
    }
    observe(checkpoint, result);
  },
  check: (_, trace, expected) => differs(checkpoint, '操作結果', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '未保存のままタブを閉じても確認しない',
      history: { enumerated: '入力だけなら離れる前に確認する' },
      law: '操作結果',
      corrupt: () => [{ checkpoint, value: { label: 'unsaved', confirmLeave: false } }],
    },
  ],
});
