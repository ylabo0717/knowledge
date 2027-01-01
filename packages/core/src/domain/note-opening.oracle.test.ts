import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { OPENING_MAX_LENGTH, openingOf } from './note.js';

/** 長い行だけ 1 行で上限を超え、ほかは何行並べても超えない */
const LONG = '長'.repeat(OPENING_MAX_LENGTH + 1);

/** 本文の行と、書き出しに出る文字。出ない行は null */
const LINES: [line: string, shown: string | null][] = [
  ['## 決まったこと', '決まったこと'],
  ['- 次回は **10 時**から', '次回は 10 時から'],
  ['', null],
  ['---', null],
  [LONG, LONG],
];
const sequences = (length: number): number[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1).flatMap((head) => LINES.map((_, line) => [...head, line]));
const histories = [0, 1, 2, 3, 4].flatMap((length) =>
  sequences(length).flatMap((lines) => [true, false].map((titled) => ({ lines, titled }))),
);

oracleProperty({
  id: 'note-opening',
  owns: ['src/domain/note.ts#openingOf'],
  law: {
    statement:
      '自分のノートの一覧の書き出しは、見出しだけで終わらず、続く本文まで上から順につなぐ。題がなければ、仮見出しに使う最初の行をくり返さない。上限を超えたら切って「…」を付ける。',
    authority: 'issue #549（抜粋に、見出しだけでなく続く本文が出る）',
    limits: '行は 5 種類を 4 行まで。コードと HTML を除く決まりは note.test.ts で確かめる。',
  },
  histories,
  label: ({ lines, titled }) => `${titled ? '題あり' : '題なし'}：${lines.join('')}`,
  model: ({ lines, titled }) => {
    const shown = lines.flatMap((line) => LINES[line]?.[1] ?? []);
    const text = (titled ? shown : shown.slice(1)).join(' ');
    if (text === '') return null;
    return text.length > OPENING_MAX_LENGTH ? `${text.slice(0, OPENING_MAX_LENGTH)}…` : text;
  },
  driver: ({ lines, titled }, observe) => {
    const body = lines.map((line) => LINES[line]?.[0]).join('\n');
    try {
      observe('書き出し', openingOf({ title: titled ? '定例' : ' ', body }));
    } catch (error) {
      observe('書き出し', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('書き出し', '続く本文まで出す', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '見出しだけで終わる',
      history: { enumerated: '題あり：01' },
      law: '続く本文まで出す',
      corrupt: () => [{ checkpoint: '書き出し', value: '決まったこと' }],
    },
  ],
});
