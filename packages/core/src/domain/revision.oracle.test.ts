import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { defaultLimits, modelCloseReason } from '../verification/revision-session/close-reason.js';
import { modelSettings } from '../verification/revision-session/model.js';
import { sessionCloseReason } from './revision.js';

const start = Date.UTC(2026, 0, 1);
const around = (ms: number) => [ms - 1, ms, ms + 1];

const histories = [undefined, modelSettings].flatMap((settings) => {
  const { idleMs: idle, maxSessionMs: max } = settings ?? defaultLimits;
  return [null, 0, ...around(max - idle), max - 1].flatMap((edit) =>
    [...new Set([edit ?? 0, ...around((edit ?? 0) + idle), ...around(max)])].map((elapsed) => ({
      settings,
      edit,
      elapsed,
    })),
  );
});

type History = (typeof histories)[number];

function session({ edit }: History) {
  return {
    startedAt: new Date(start),
    lastEditedAt: edit === null ? null : new Date(start + edit),
  };
}

oracleProperty({
  id: 'revision-session-close',
  owns: ['src/domain/revision.ts#sessionCloseReason'],
  law: {
    statement:
      '最終編集（未入力なら開始）からの休止時間か、開始からの上限に達したら区切る。両方に達したら休止を優先する。',
    authority: 'revision.test.ts の sessionCloseReason と編集セッションのモデル',
    limits: '既定値と探索用の設定で各期限の前後 1 ミリ秒を調べる。版の作成と保存は対象外。',
  },
  histories,
  label: ({ settings, edit, elapsed }) =>
    `${settings ? '探索用' : '既定値'} 最終編集 ${edit ?? '未入力'} 経過 ${elapsed}ms`,
  model: (h) => modelCloseReason(session(h), new Date(start + h.elapsed), h.settings),
  driver: (h, observe) => {
    let reason: unknown;
    try {
      reason = sessionCloseReason(session(h), new Date(start + h.elapsed), h.settings);
    } catch (error) {
      reason = { error: String(error) };
    }
    observe('区切り', reason);
  },
  check: (_, trace, expected) => differs('区切り', 'reason', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '未入力のセッションをすぐ区切る',
      history: { enumerated: 0 },
      law: 'reason',
      corrupt: () => [{ checkpoint: '区切り', value: 'idle' }],
    },
  ],
});
