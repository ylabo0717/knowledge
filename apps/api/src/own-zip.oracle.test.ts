import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { noteIndex } from './own-zip.js';
import { MAX_FILES } from './zip-utils.js';

oracleProperty({
  id: 'zip-note-index',
  owns: ['src/own-zip.ts#noteIndex'],
  law: {
    statement: '2件以上の同梱原稿は、ファイル数に空きがあれば、IDと実際の展開先が1対1になる。',
    authority: '#351 P18',
    limits: '同名の原稿3件の部分集合と並べ替え、ZIPの上限。',
  },
  histories: [
    '',
    'a',
    'b',
    'c',
    'ab',
    'ba',
    'bc',
    'cb',
    'ca',
    'ac',
    'cab',
    'abc',
    'bca',
    'bac',
    'cba',
    'acb',
  ].flatMap((keys) => [0, 1].map((free) => ({ keys, free }))),
  label: ({ keys, free }) => `${keys}・${free}`,
  model: ({ keys, free }) =>
    !free || keys.length < 2 ? null : [...keys].map((key, i) => [key, `${i + 1}-資料/README.md`]),
  driver: ({ keys, free }, observe) => {
    try {
      const text = noteIndex(
        [...keys].map((id, i) => ({ id, path: `${i + 1}-資料/README.md` })),
        MAX_FILES - free,
      );
      observe(
        '展開後',
        text === null
          ? null
          : text
              .split('\n')
              .map((line) => line.match(/^- `\/notes\/(\w+)` \[([^\]]+)\]\(\.\/\2\)$/)?.slice(1)),
      );
    } catch (error) {
      observe('展開後', String(error));
    }
  },
  check: (_, trace, expected) => differs('展開後', 'IDと展開先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '移動先が同じ',
      history: { enumerated: 'ab・1' },
      law: 'IDと展開先',
      corrupt: () => [
        {
          checkpoint: '展開後',
          value: [
            ['a', '1-資料/README.md'],
            ['b', '1-資料/README.md'],
          ],
        },
      ],
    },
  ],
});
