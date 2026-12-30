import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { initialAutosave, newAutosave } from './autosave';
import { askDailyDate } from './daily-choice';
import { note } from './testing/autosave-scenario';

const opened = '2026-12-31';
const next = '2027-01-01';
const scenarios = [
  '空',
  '本文あり',
  '題だけ',
  'タグだけ',
  '絵文字だけ',
  'AI生成の印だけ',
  'タグ入力中',
  '変換中',
  '送信中',
  '添付待ち',
  '添付の失敗',
  '保存先不明',
  '作成済み',
];
const dates = [
  { today: '', choice: '', ask: false },
  { today: opened, choice: '', ask: false },
  { today: next, choice: '', ask: true },
  { today: next, choice: next, ask: false },
  { today: '2027-01-02', choice: next, ask: true },
];
oracleProperty({
  id: 'daily-choice',
  owns: ['lib/daily-choice.ts#askDailyDate'],
  law: {
    statement:
      '開いた日と違う日には、何も入力していないときだけ保存先を選ぶ。すでに選んだ日には聞き直さない。',
    authority: 'Issue #349 P04',
    limits:
      '大みそかから翌々日まで。初期表示、確認後、本文と添付の状態。押した後の実際の保存先はブラウザーで照合。',
  },
  histories: dates.flatMap((date) => scenarios.map((scenario) => ({ ...date, scenario }))),
  label: ({ today, choice, scenario }) => [today, choice, scenario].join('/'),
  model: ({ ask, scenario }) => ask && scenario === '空',
  driver: ({ today, choice, scenario }, observe) => {
    const state =
      scenario === '作成済み' ? initialAutosave(note(1, '')) : newAutosave('key', opened);
    if (scenario === '本文あり') state.draft = { ...state.draft, markdown: '本文' };
    if (scenario === '題だけ') state.draft = { ...state.draft, title: '訪問' };
    if (scenario === 'タグだけ') state.draft = { ...state.draft, tags: ['会議'] };
    if (scenario === '絵文字だけ') state.draft = { ...state.draft, emoji: '📝' };
    if (scenario === 'AI生成の印だけ') state.draft = { ...state.draft, aiGenerated: true };
    if (scenario === '送信中') state.status = { kind: 'saving', sent: state.draft, flush: false };
    if (scenario === '保存先不明' && state.note.id === null)
      state.note = { ...state.note, inDoubt: state.draft };
    try {
      observe(
        '日付',
        askDailyDate(
          opened,
          today,
          choice,
          state,
          scenario === '変換中' || scenario === 'タグ入力中',
          {
            uploading: Number(scenario === '添付待ち'),
            failed: Number(scenario === '添付の失敗'),
          },
        ),
      );
    } catch (e) {
      observe('日付', String(e));
    }
  },
  check: (_, trace, expected) => differs('日付', '選択の要否', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '未入力でも日が変わったことを知らせない',
      history: { enumerated: `${next}//空` },
      law: '選択の要否',
      corrupt: () => [{ checkpoint: '日付', value: false }],
    },
  ],
});
