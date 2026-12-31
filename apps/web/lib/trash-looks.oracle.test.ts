import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { alikeItems } from './trash-looks';

/** 題がない、書き出しがない、境目だけが違う、の組み合わせを含む見え方 */
const looks = [
  { title: '日報', opening: '本日の予定' },
  { title: '日報', opening: null },
  { title: '日報本日', opening: 'の予定' },
  { title: '', opening: '' },
];
const upTo = (length: number): (typeof looks)[] =>
  length === 0
    ? [[]]
    : upTo(length - 1).flatMap((rows) =>
        rows.length < length - 1 ? [rows] : [rows, ...looks.map((look) => [...rows, look])],
      );

oracleProperty({
  id: 'trash-looks',
  owns: ['lib/trash-looks.ts#alikeItems'],
  law: {
    statement: 'ゴミ箱の一覧で ID を出すのは、題と書き出しの両方が同じ行がほかにもある行だけ。',
    authority:
      '題と書き出しが同じノートを取り違えて戻すか消すのを防ぎ、見分けられる行には ID を出さない',
    limits: '4 件までの一覧。題の仮見出しの作り方は draftHeading の検査に任せる',
  },
  histories: upTo(4),
  label: (rows) => rows.map(({ title, opening }) => `${title}/${opening}`).join('、') || '0 件',
  model: (rows) =>
    rows.map((row, i) =>
      rows.some(
        (other, j) => i !== j && row.title === other.title && row.opening === other.opening,
      ),
    ),
  driver: (rows, observe) => {
    const items = rows.map((look) => ({ look }));
    const alike = alikeItems(items, ({ look }) => look);
    observe(
      'ID を出す行',
      items.map((item) => alike.has(item)),
    );
  },
  check: (_, trace, expected) =>
    differs('ID を出す行', '見分け', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '2 つ目の行にだけ ID を出す',
      history: { enumerated: '日報/本日の予定、日報/本日の予定' },
      law: '見分け',
      corrupt: (t) => t.map((o) => ({ ...o, value: [false, true] })),
    },
  ],
});
