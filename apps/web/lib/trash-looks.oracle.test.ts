import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { alikeItems } from './trash-looks';

/** 題がない、書き出しがない、境目だけが違う、の組み合わせを含む見え方。seen は、空白をまとめたあとの、画面で見えるもの */
const looks = [
  { title: '日報', opening: '本日の予定', seen: 'A' },
  { title: ' 日報 ', opening: '本日の予定\n', seen: 'A' },
  { title: '日  報', opening: null, seen: 'B' },
  { title: '日 報', opening: '', seen: 'B' },
  { title: '日報', opening: null, seen: 'C' },
  { title: '日報本日', opening: 'の予定', seen: 'D' },
  { title: '', opening: '', seen: 'E' },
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
    statement:
      'ゴミ箱の一覧で ID を出すのは、題と書き出しの両方が同じに見える行がほかにもある行だけ。',
    authority:
      '題と書き出しが同じノートを取り違えて戻すか消すのを防ぎ、見分けられる行には ID を出さない',
    limits: '4 件までの一覧。題の仮見出しの作り方は draftHeading の検査に任せる',
  },
  histories: upTo(4),
  label: (rows) =>
    rows
      .map(({ title, opening }) => `${JSON.stringify(title)}/${JSON.stringify(opening)}`)
      .join('、') || '0 件',
  model: (rows) =>
    rows.map((row, i) => rows.some((other, j) => i !== j && row.seen === other.seen)),
  driver: (rows, observe) => {
    const items = rows.map((look) => ({ look }));
    let answer: boolean[] | string;
    try {
      const alike = alikeItems(items, ({ look }) => look);
      answer = items.map((item) => alike.has(item));
    } catch (error) {
      answer = String(error);
    }
    observe('ID を出す行', answer);
  },
  check: (_, trace, expected) =>
    differs('ID を出す行', '見分け', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '2 つ目の行にだけ ID を出す',
      history: { enumerated: '"日報"/"本日の予定"、"日報"/"本日の予定"' },
      law: '見分け',
      corrupt: (t) => t.map((o) => ({ ...o, value: [false, true] })),
    },
  ],
});
