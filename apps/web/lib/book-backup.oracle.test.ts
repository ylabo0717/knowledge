import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { bookBackup } from './book-backup';

oracleProperty({
  id: 'book-backup',
  owns: ['lib/book-backup.ts#bookBackup'],
  law: {
    statement: '保存を断られた本の控えには、紹介文と手元の並びを保ち、章だけに順に番号を付ける。',
    authority: '#345 O07',
    limits:
      '見出し2つ、同名の章と読めない章を含む最大3章。クリップボードとサーバーの競合は画面で確認。',
  },
  histories: ['', '月曜\n宿題あり'].flatMap((description) =>
    ['空', '先頭', '途中', '末尾', '同名'].flatMap((position) =>
      [false, true].map((reverse) => ({ description, position, reverse })),
    ),
  ),
  label: ({ description, position, reverse }) =>
    [description ? '紹介あり' : '紹介なし', position, reverse ? '逆順' : '順'].join('・'),
  model: ({ description, position, reverse }) => {
    const prefix = description ? '輪読会\n\n月曜\n宿題あり' : '輪読会';
    if (position === '空') return prefix;
    if (position === '同名')
      return [prefix, '', '【第1週】', '1. 演習', '2. 演習', '【第2週】', '3. 読めないノート'].join(
        '\n',
      );
    const first = reverse ? '1. #72 演習' : '1. #35 演習';
    const second = reverse ? '2. #35 演習' : '2. #72 演習';
    const heading = '【第2週】';
    const last = '3. 読めないノート';
    const contents =
      position === '先頭'
        ? [heading, first, second, last]
        : position === '途中'
          ? [first, heading, second, last]
          : [first, second, last, heading];
    return [prefix, '', '【第1週】', ...contents].join('\n');
  },
  driver: ({ description, position, reverse }, observe) => {
    const labels = position === '同名' ? ['演習', '演習'] : ['#35 演習', '#72 演習'];
    if (reverse) labels.reverse();
    const rows: { kind: 'heading' | 'note'; label: string }[] = [...labels, '読めないノート'].map(
      (label) => ({
        kind: 'note',
        label,
      }),
    );
    rows.splice(
      position === '同名' ? 2 : position === '末尾' ? rows.length : position === '途中' ? 1 : 0,
      0,
      {
        kind: 'heading',
        label: '【第2週】',
      },
    );
    rows.unshift({ kind: 'heading', label: '【第1週】' });
    try {
      observe('控え', bookBackup('輪読会', description, position === '空' ? [] : rows));
    } catch (error) {
      observe('控え', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('控え', '紹介文と順序', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '保存済みの並びで控える',
      history: { enumerated: '紹介なし・先頭・逆順' },
      law: '紹介文と順序',
      corrupt: () => [
        {
          checkpoint: '控え',
          value: '輪読会\n\n【第1週】\n【第2週】\n1. #35 演習\n2. #72 演習\n3. 読めないノート',
        },
      ],
    },
  ],
});
