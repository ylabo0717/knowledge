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

const prices = [
  {
    name: '未公開',
    visibility: 'public',
    publishedRevision: null,
    hasUnpublishedChanges: true,
    amount: 50,
    source: '下書きを挿入',
  },
  {
    name: '公開中',
    visibility: 'public',
    publishedRevision: 1,
    hasUnpublishedChanges: false,
    amount: 60,
    source: '下書きを挿入',
  },
  {
    name: '公開後の変更',
    visibility: 'public',
    publishedRevision: 1,
    hasUnpublishedChanges: true,
    amount: 35,
    source: '下書きを挿入（未公開の変更あり）',
  },
  {
    name: '非公開で確定後の変更',
    visibility: 'private',
    publishedRevision: 1,
    hasUnpublishedChanges: true,
    amount: 25,
    source: '下書きを挿入（確定していない変更あり）',
  },
  {
    name: '限定公開で変更',
    visibility: 'restricted',
    publishedRevision: 1,
    hasUnpublishedChanges: true,
    amount: 45,
    source: '下書きを挿入（変更あり）',
  },
] as const;
oracleProperty({
  id: 'template-preview',
  owns: ['lib/own-templates.ts#ownTemplateSource'],
  law: {
    statement:
      '同名のひな形から案件を選ぶ前に、下書きの金額と公開範囲に応じた変更の案内を示す。選んだ下書きだけを入れ、版が変わったら入力を残す。',
    authority:
      'GitHub #350 P09・P10 と GET /me/notes の opening、visibility、publishedRevision、hasUnpublishedChanges',
    limits:
      '公開時は60万円。書き出しに金額が含まれる下書き2件を並べる。画面幅や読み上げ名は実機で確かめる。',
  },
  histories: prices.flatMap((price) =>
    [0, 1].flatMap((index) => [false, true].map((stale) => ({ price, index, stale }))),
  ),
  label: ({ price, index, stale }) => [price.name, index, stale ? '変更' : '同版'].join('・'),
  model: ({ price, stale }) => ({
    候補の種類: 'template',
    案内: `${price.source} · A社 · 2026/12/01 9:00 JST 更新\n見積は${price.amount}万円`,
    読込: [[{ id: 'a' }]],
    本文: stale ? '/商談' : `見積は${price.amount}万円`,
    再選択: stale,
  }),
  driver: async ({ price, index, stale }, observe) => {
    let value: unknown;
    try {
      const chosen = {
        id: 'a',
        title: '商談定例',
        tags: ['A社', 'ひな形'],
        version: 3,
        visibility: price.visibility,
        publishedRevision: price.publishedRevision,
        hasUnpublishedChanges: price.hasUnpublishedChanges,
        opening: `見積は${price.amount}万円`,
      };
      const other = {
        id: 'b',
        title: '商談定例',
        tags: ['ひな形', 'B社'],
        opening: '見積は80万円',
      };
      const { option, getDraft, editor, report } = await pick(
        '/商談«»',
        index === 0 ? [chosen, other] : [other, chosen],
        Promise.resolve({
          ...chosen,
          version: stale ? 4 : 3,
          markdown: stale ? '見積は20万円' : chosen.opening,
        }),
        index,
      );
      value = {
        候補の種類: option.type,
        案内: option.detail,
        読込: getDraft.mock.calls,
        本文: editor.state.doc.toString(),
        再選択: report.mock.calls.some(([message]) => message?.includes('選び直してください')),
      };
    } catch (error) {
      value = { 例外: String(error) };
    }
    observe('候補と挿入', value);
  },
  check: (_, trace, expected) =>
    differs('候補と挿入', '案件と下書き', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '公開中の金額を案内する',
      history: { enumerated: '公開後の変更・1・同版' },
      law: '案件と下書き',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: {
            ...(o.value as object),
            案内: '下書きを挿入 · A社 · 2026/12/01 9:00 JST 更新\n見積は60万円',
          },
        })),
    },
  ],
});
