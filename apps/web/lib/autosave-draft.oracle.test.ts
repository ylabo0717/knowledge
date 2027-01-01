/** 原稿の写し、開いた直後の保存状態、保存までの待ち時間、タグの比較を調べる */

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import {
  autosaveDelay,
  type Draft,
  draftText,
  initialAutosave,
  sameTags,
  transition,
} from './autosave';
import { note } from './testing/autosave-scenario';

// 変異で例外が出た場合も、正常な結果と区別して照合する。
function resultOf(read: () => unknown): unknown {
  try {
    return read();
  } catch (error) {
    return { threw: String(error) };
  }
}

const editor = wordsIn('Editor');
const copies: { name: string; draft: Draft; text: string }[] = [];
const bodies = ['', '手順\n\n1. 調査 🔍\n', '長'.repeat(4096)];

// 題・タグ・絵文字・AI 生成の印の有無を独立に選び、本文だけの場合も含める。
for (let flags = 0; flags < 16; flags++) {
  const header = [
    flags & 1 && '復旧 #1',
    flags & 2 && 'タグ: C++、設計',
    flags & 4 && '絵文字: 📌',
    flags & 8 && 'AI 生成: はい',
  ]
    .filter(Boolean)
    .join('\n');
  for (const [index, markdown] of bodies.entries()) {
    copies.push({
      name: `項目${flags}・本文${index}`,
      draft: {
        title: flags & 1 ? '復旧 #1' : '',
        tags: flags & 2 ? ['C++', '設計'] : [],
        emoji: flags & 4 ? '📌' : null,
        aiGenerated: Boolean(flags & 8),
        markdown,
      },
      text: [header, markdown].filter(Boolean).join('\n\n'),
    });
  }
}

oracleProperty({
  id: 'autosave-draft-copy',
  owns: ['lib/autosave.ts#draftText'],
  law: {
    statement: '別の場所に残す原稿には入力した項目だけを添え、本文の改行も残す',
    authority: 'autosave.test.ts の「手元の原稿の写し」と draftText のコメント',
    limits: '日本語でのコピー用テキスト。クリップボードへの書き込みは含めない。',
  },
  histories: copies,
  label: ({ name }) => name,
  model: ({ text }) => text,
  driver: ({ draft }, observe) => {
    observe(
      '写し',
      resultOf(() => draftText(draft, editor, jaNoteWords)),
    );
  },
  check: (_, trace, expected) => differs('写し', '原稿', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '本文を落とす',
      history: { enumerated: '項目1・本文1' },
      law: '原稿',
      corrupt: () => [{ checkpoint: '写し', value: '復旧 #1' }],
    },
  ],
});

oracleProperty({
  id: 'autosave-open',
  owns: ['lib/autosave.ts#initialAutosave', 'lib/autosave.ts#FRESH'],
  law: {
    statement:
      '開いた原稿は保存済みで、公開の結果も公開を止めた秘密情報も表示せず、書き換える前に送信しない',
    authority: 'autosave.test.ts の既存ノートを開く例と autosave.ts の PublishResult のコメント',
    limits: '既存ノートを開いて保存を要求するまで。新規作成を含めない。',
  },
  histories: copies,
  label: ({ name }) => name,
  model: ({ draft }) => ({
    draft,
    saved: draft,
    lastPublish: null,
    secretsFound: null,
    save: null,
  }),
  driver: ({ draft }, observe) => {
    observe(
      '開いた直後',
      resultOf(() => {
        const state = initialAutosave({ ...note(1, ''), ...draft });
        return {
          draft: state.draft,
          saved: state.saved,
          lastPublish: state.lastPublish,
          secretsFound: state.secretsFound,
          save: transition(state, { type: 'save' }).save,
        };
      }),
    );
  },
  check: (_, trace, expected) =>
    differs('開いた直後', '初期状態', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '別の原稿の公開結果を表示する',
      history: { enumerated: '項目1・本文1' },
      law: '初期状態',
      corrupt: (_, { draft }) => [
        {
          checkpoint: '開いた直後',
          value: {
            draft,
            saved: draft,
            save: null,
            secretsFound: null,
            lastPublish: { kind: 'published', revision: 1 },
          },
        },
      ],
    },
  ],
});

const delays = [
  [0, 1500],
  [8499, 1500],
  [8500, 1500],
  [8501, 1499],
  [9999, 1],
  [10000, 0],
  [10001, 0],
  [60000, 0],
] as const;

oracleProperty({
  id: 'autosave-delay',
  owns: ['lib/autosave.ts#autosaveDelay'],
  law: {
    statement: '入力後は最大1.5秒待ち、未保存になってから10秒を過ぎれば待たない',
    authority: 'autosave.test.ts の autosaveDelay の例と AUTOSAVE_MAX_WAIT_MS のコメント',
    limits: '待ち時間が切り替わる境界と前後のミリ秒。変換中のタイマーは含めない。',
  },
  histories: delays.map(([waited, delay]) => ({ waited, delay })),
  label: ({ waited }) => `${waited}ms経過`,
  model: ({ delay }) => delay,
  driver: ({ waited }, observe) =>
    observe(
      '残り時間',
      resultOf(() => autosaveDelay(waited)),
    ),
  check: (_, trace, expected) => differs('残り時間', '保存まで', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '期限を過ぎても1.5秒待つ',
      history: { enumerated: '10001ms経過' },
      law: '保存まで',
      corrupt: () => [{ checkpoint: '残り時間', value: 1500 }],
    },
  ],
});

const tags: [string, string[], string[], boolean][] = [
  ['空', [], [], true],
  ['追加', [], ['設計'], false],
  ['末尾を削除', ['設計', 'C++'], ['設計'], false],
  ['順序', ['設計', 'C++'], ['C++', '設計'], false],
  ['表記をそろえる', [' Ｃ＋＋ ', '設計'], ['C++', '設計'], true],
  ['最初の表記を残す', ['Web', 'WEB', 'Web'], ['Web'], true],
  ['最初の表記が違う', ['WEB', 'Web'], ['Web'], false],
];
oracleProperty({
  id: 'autosave-tags',
  owns: ['lib/autosave.ts#sameTags'],
  law: {
    statement: '保存時に同じタグになるかを、順序と最初の表記も含めて比べる',
    authority: 'autosave.ts の sameTags のコメントと autosave.test.ts の公開中の版のタグの例',
    limits: '空、追加、削除、並び替え、全半角、空白、英字の大小と重複。',
  },
  histories: tags.map(([name, left, right, same]) => ({ name, left, right, same })),
  label: ({ name }) => name,
  model: ({ same }) => [same, same],
  driver: ({ left, right }, observe) =>
    observe(
      '比較',
      resultOf(() => [sameTags(left, right), sameTags(right, left)]),
    ),
  check: (_, trace, expected) => differs('比較', 'タグ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '先頭が同じなら末尾を無視する',
      history: { enumerated: '末尾を削除' },
      law: 'タグ',
      corrupt: () => [{ checkpoint: '比較', value: [true, true] }],
    },
  ],
});
