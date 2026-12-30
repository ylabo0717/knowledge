import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { pick } from './testing/pick-template';

const selected = { id: 't-1', title: '記号見本', version: 0, tags: ['研修', 'ひな形'] };
const replies = [
  { name: '同じ下書き', change: {} },
  { name: '本文だけ変更', change: { version: 1 } },
  { name: '別の原稿', change: { id: 't-2' } },
  { name: '改題', change: { title: '別件' } },
  { name: 'タグを外す', change: { tags: ['研修'] } },
  { name: 'タグを追加', change: { tags: ['研修', 'ひな形', '訪問'] } },
  { name: 'タグを置換', change: { tags: ['連絡', 'ひな形'] } },
];
const examples = [
  '    [[訪問記号]] __init__',
  '\t見本  ',
  '説明  \n続き',
  '  見出し\n\n本文  ',
  '',
];
const histories = replies.flatMap((reply) =>
  examples.flatMap((body, index) =>
    ['', ' \t\r\n\r\n'].map((padding) => ({ reply, body, index, padding })),
  ),
);
oracleProperty({
  id: 'template-selection',
  owns: [
    'lib/own-templates.ts#ownTemplateSource',
    'lib/own-templates.ts#insertTemplate',
    'lib/own-templates.ts#insertTemplateSpec',
  ],
  law: {
    statement:
      '選んだ下書きが同じなら本文の字下げと行末の空白を保つ。別の版・題・タグ・原稿なら選び直すまで入力を変えない。',
    authority: 'GitHub #350 P07・P08、web-notes-own-template の下書きの挿入',
    limits:
      '本人が行頭の候補を選ぶ。版だけの更新と、応答が個々の項目だけ食い違う場合を含む。公開と通知の配信は含めない。',
  },
  histories,
  label: ({ reply, index, padding }) => `${reply.name}・${index}${padding ? '・空行あり' : ''}`,
  model: ({ reply, body }) =>
    reply.name === '同じ下書き'
      ? { 読込: [[{ id: selected.id }]], 本文: body, 選択結果: [null] }
      : { 読込: [[{ id: selected.id }]], 本文: '/記号', 選択結果: ['選び直し'] },
  driver: async ({ reply, body, padding }, observe) => {
    let value: unknown;
    try {
      const markdown = padding + body.replaceAll('\n', '\r\n') + (padding ? '\r\n \t' : '');
      const { editor, report, getDraft } = await pick(
        '/記号«»',
        [selected],
        Promise.resolve({ ...selected, ...reply.change, markdown }),
      );
      value = {
        読込: getDraft.mock.calls,
        本文: editor.state.doc.toString(),
        選択結果: report.mock.calls.map(([message]) =>
          message?.includes('選び直してください') ? '選び直し' : message,
        ),
      };
    } catch (error) {
      value = { 例外: String(error) };
    }
    observe('選択後', value);
  },
  check: (_, trace, expected) => differs('選択後', '原稿の保護', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '記法の見本がリンクになる',
      history: { enumerated: '同じ下書き・0' },
      law: '原稿の保護',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), 本文: '[[訪問記号]] __init__' },
        })),
    },
    {
      name: '選んだ版より新しい本文を入れる',
      history: { enumerated: '本文だけ変更・1' },
      law: '原稿の保護',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), 本文: '別件', 選択結果: [null] },
        })),
    },
  ],
});
