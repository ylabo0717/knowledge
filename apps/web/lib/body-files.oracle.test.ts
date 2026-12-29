import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { embeddableFiles, toggleEmbed } from './body-files';
import { stateOf } from './testing/marked-state';

const firstPath = '/files/0190c3a2-1111-7000-8000-00000000000a';
const secondPath = '/files/0190c3a2-1111-7000-8000-00000000000b';
const histories = [];
for (const a of ['pdf', 'webm']) {
  for (const b of ['pdf', 'mp4']) {
    for (const gap of [
      '\n',
      '\n\n',
      '\\\n',
      '  \n',
      '\\\n\\\n',
      '\\\n  \\\n\\\n',
      '  \n\\\n',
      '\n\\\n',
    ]) {
      for (const index of [0, 1]) {
        const first = `![A](${firstPath}/a.${a})`;
        const second = `![B](${secondPath}/b.${b})`;
        histories.push({ first, second, gap, index });
      }
    }
  }
}
oracleProperty({
  id: 'body-files',
  owns: ['lib/body-files.ts#embeddableFiles', 'lib/body-files.ts#toggleEmbed'],
  law: {
    statement:
      '続く2件の動画・資料はどちらも選べて、片方だけをカードにしてももう片方を埋め込める。',
    authority: '#344 N15',
    limits: '埋め込み2件の改行・空行・強制改行と順番。カードと埋め込みを別段落に分ける。',
  },
  histories,
  label: ({ first, second, gap, index }) => [first, second, JSON.stringify(gap), index].join('/'),
  model: ({ first, second, index, gap }) => ({
    text: index === 0 ? first.slice(1) + '\n\n' + second : first + '\n\n' + second.slice(1),
    positions: index === 0 ? [first.length] : [first.length + gap.length + second.length],
  }),
  driver: ({ first, second, gap, index }, observe) => {
    let value: unknown;
    try {
      const state = stateOf(first + gap + second);
      const file = embeddableFiles(state, 0, state.doc.length)[index];
      const at = index === 0 ? first.length : first.length + gap.length;
      value = file && {
        text: state.update(toggleEmbed(file)).state.doc.toString(),
        positions: embeddableFiles(state, at, at).map((item) => item.to),
      };
    } catch (error) {
      value = { threw: String(error) };
    }
    observe('本文', value);
  },
  check: (_, trace, expected) =>
    differs('本文', '選んだ資料だけ変更', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '2件目の操作を先頭に適用',
      history: { enumerated: `![A](${firstPath}/a.pdf)/![B](${secondPath}/b.pdf)/"\\n"/1` },
      law: '選んだ資料だけ変更',
      corrupt: () => [
        { checkpoint: '本文', value: `[A](${firstPath}/a.pdf)\n\n![B](${secondPath}/b.pdf)` },
      ],
    },
  ],
});

const cases = [];
const photo = `![写真](${secondPath}/x.png)`;
for (const name of ['a.pdf', 'b.mp4']) {
  const card = `[資料](${firstPath}/${name})`;
  const file = '!' + card;
  for (const space of ['\u3000', '\u00a0']) {
    for (const prefix of [space, '   ' + space, space + '\t', ' ' + space + '    ']) {
      cases.push({ text: prefix + file, expected: prefix + card });
      cases.push({ text: prefix + card, expected: prefix + file });
      cases.push({ text: '前\n' + prefix + file, expected: '前\n\n' + prefix + file });
      cases.push({ text: file + '\n' + prefix + file, expected: card + '\n\n' + prefix + file });
    }
    for (const indent of ['    ', '   \t']) {
      cases.push({ text: '前\n' + indent + space + file, expected: null });
      cases.push({ text: file + '\n' + indent + space + file, expected: null });
    }
  }
  for (const gap of ['\n', '\\\n\\\n']) {
    for (const indent of ['    ', '\t', '  \t']) {
      cases.push({ text: '前' + gap + indent + file, expected: null });
      cases.push({ text: file + gap + indent + file, expected: null });
    }
    for (const tail of [
      '    後',
      '\t後',
      '  \t後',
      '  2. 後',
      '2) 後',
      '+',
      '<span>',
      '    後\n別',
      '  [注\n釈]:\n/a',
      '[注]: /a',
      '[注]:\n/a',
    ]) {
      cases.push({ text: file + gap + tail, expected: null });
    }
    cases.push({ text: file + gap + '   後', expected: file + '\n\n   後' });
    cases.push({ text: '前' + gap + '   ' + file, expected: '前\n\n   ' + file });
  }
  cases.push({
    text: '上\\\n前\\\n\\\n' + file + '\\\n\\\n後\\\n下',
    expected: '上\\\n前\n\n' + file + '\n\n後\\\n下',
  });
  cases.push({ text: '\\\n' + file, expected: '\n\n' + card });
  for (const gap of ['\n', '\\\n', '\\\n\\\n']) {
    cases.push({ text: photo + gap + file, expected: photo + '\n\n' + card });
    cases.push({ text: file + gap + photo, expected: card + '\n\n' + photo });
  }
}
for (const image of [
  '![外](https://example.com/x.png)',
  '![外](/files/invalid/x.png)',
  '![空]()',
]) {
  const file = `![資料](${firstPath}/a.pdf)`;
  for (const gap of ['\n', '\\\n']) {
    cases.push({ text: image + gap + file, expected: image + '\n\n' + file });
    cases.push({ text: file + gap + image, expected: file + '\n\n' + image });
  }
}
for (const prefix of ['', '説明\n', '*前*\n']) {
  for (const suffix of ['', '\n説明', '\n*後*']) {
    for (const name of ['a.pdf', 'a.WEBM']) {
      const card = `[説明](${firstPath}/${name})`;
      const image = `!${card}`;
      const text = prefix + image + suffix;
      const expected =
        prefix || suffix
          ? (prefix ? prefix + '\n' : '') + image + (suffix ? '\n' + suffix : '')
          : card;
      cases.push({ text, expected });
      cases.push({ text: prefix + card + suffix, expected: prefix || suffix ? null : image });
    }
  }
}
for (const text of [
  '',
  '文字',
  `- ![A](${firstPath}/a.pdf)`,
  `- 説明\n  ![A](${firstPath}/a.pdf)`,
  `![A](${firstPath}/a.pdf)\n===`,
  `> ![A](${firstPath}/a.pdf)`,
  `前 ![A](${firstPath}/a.pdf)`,
  `![A](${firstPath}/a.pdf) 後`,
  `![A](${firstPath}/a.png)`,
  '![A](https://example.com/a.pdf)',
  `![A](${firstPath}/a.pdf?test)`,
  `![A](${firstPath}/a.pdf)![A](${firstPath}/a.pdf)`,
  '[名前][ref]',
  `![ラベル\n2](${firstPath}/a.pdf)`,
])
  cases.push({ text, expected: null });

oracleProperty({
  id: 'body-file-caption',
  owns: ['lib/body-files.ts#embeddableFiles', 'lib/body-files.ts#toggleEmbed'],
  law: {
    statement:
      '前後に説明が続く埋め込みは、記法と説明を残して空行で分ける。段落を分けるとコードやリストなどに変わる行、文中の添付や外部リンクは変えない。',
    authority: '#344 N14 と body-files.test.ts',
    limits:
      '動画とPDFの前後に通常文、斜体、添付画像、外部画像、字下げ、タブと全角空白・改行しない空白の順序、リスト番号や参照定義、行の途中、リストと引用。',
  },
  histories: cases,
  label: ({ text }) => JSON.stringify(text),
  model: ({ expected }) => expected,
  driver: ({ text }, observe) => {
    let result: unknown;
    try {
      const state = stateOf(text);
      const [file] = embeddableFiles(state, 0, state.doc.length);
      result = file ? state.update(toggleEmbed(file)).state.doc.toString() : null;
    } catch (error) {
      result = { threw: String(error) };
    }
    observe('区切り', result);
  },
  check: (_, trace, expected) =>
    differs('区切り', '説明を別段落にする', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '斜体を続けた場合に操作が出ない',
      history: { enumerated: JSON.stringify(`![説明](${firstPath}/a.WEBM)\n*後*`) },
      law: '説明を別段落にする',
      corrupt: () => [{ checkpoint: '区切り', value: null }],
    },
  ],
});
