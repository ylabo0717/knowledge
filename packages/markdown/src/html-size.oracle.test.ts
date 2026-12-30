import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { HTML_MAX_LENGTH, HtmlTooLargeError, renderNote } from './index.js';

const SIZE = 400_000;
const url = `https://example.com/${'a'.repeat(SIZE)}`;
/** 上限に収まる参照の数の最大 */
const FITS = Math.floor(HTML_MAX_LENGTH / SIZE);

const forms = {
  リンク: (n: number) => `[a]: ${url}\n\n${'[a] '.repeat(n)}`,
  大文字の参照: (n: number) => `[a]: ${url}\n\n${'[文][A] '.repeat(n)}`,
  // 外の画像は、画像の行き先とリンクの行き先の 2 か所に写る
  画像: (n: number) => `[a]: ${url}\n\n${'![a] '.repeat(n / 2)}`,
  題: (n: number) => `[a]: https://example.com "${'a'.repeat(SIZE)}"\n\n${'[a] '.repeat(n)}`,
  // & は HTML で 6 文字（&#x26;）になる
  置き換えで延びる: (n: number) =>
    `[a]: https://example.com/?${'&'.repeat(SIZE / 6)}\n\n${'[a] '.repeat(n)}`,
  // 見出しより短い行には、空の升目が足される。升目 1 つを 100 文字と数える
  足りない升目: (n: number) =>
    `${'|a'.repeat(SIZE / 1000 + 1)}|\n${'|-'.repeat(SIZE / 1000 + 1)}|\n${'|a|\n'.repeat(n * 10)}`,
  // 同じ名前の定義は先のものだけが使われる。長いほうが使われなければ、いくつ参照しても小さい
  使わない定義: (n: number) => `[a]: https://example.com\n[a]: ${url}\n\n${'[a] '.repeat(n)}`,
};
type Form = keyof typeof forms;

oracleProperty({
  id: 'html-size',
  owns: [
    'src/index.ts#lengthGuard',
    'src/index.ts#remarkExpansionGuard',
    'src/index.ts#rehypeSizeGuard',
    'src/index.ts#renderNote',
  ],
  law: {
    statement:
      '変換した HTML が上限を超える本文は HtmlTooLargeError で断り、上限に収まる本文はそのまま変換する。',
    authority: 'HTML_MAX_LENGTH のコメント',
    limits: '上限の前後 2 割の細かい境目は決めない。',
  },
  histories: (Object.keys(forms) as Form[]).flatMap((form) =>
    [0, FITS - 6, FITS + 6].map((count) => ({ form, count })),
  ),
  label: ({ form, count }) => `${form} ${count}`,
  model: ({ form, count }) => (form !== '使わない定義' && count > FITS ? '断る' : '変換する'),
  driver: async ({ form, count }, observe) => {
    try {
      const { html } = await renderNote(forms[form](count));
      observe('結果', html.length > HTML_MAX_LENGTH ? '上限を超えて変換した' : '変換する');
    } catch (error) {
      observe('結果', error instanceof HtmlTooLargeError ? '断る' : String(error));
    }
  },
  check: (_, trace, expected) => differs('結果', '上限で断る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '大きいまま返す',
      history: { enumerated: `リンク ${FITS + 6}` },
      law: '上限で断る',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: '上限を超えて変換した' })),
    },
  ],
});
