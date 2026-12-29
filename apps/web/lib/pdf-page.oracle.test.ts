import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { initialPdfPage } from './pdf-page';

const histories = [];
for (const count of [1, 5, 7]) {
  for (const hash of [
    '',
    '#pdf-page-0',
    '#pdf-page-1',
    '#pdf-page-5',
    '#pdf-page-7',
    '#pdf-page-8',
    '#pdf-page-1.5',
    '#pdf-page-3x',
    '#other',
  ]) {
    for (const saved of [null, 1, 4, 7, 8]) histories.push({ count, hash, saved });
  }
}
oracleProperty({
  id: 'pdf-page',
  owns: ['lib/pdf-page.ts#initialPdfPage'],
  law: {
    statement: '指定された実在するページを過去の閲覧位置より優先し、両方ともなければ先頭から読む。',
    authority: '#342 N05・N06',
    limits:
      '1・5・7ページの資料と保存済みページ、範囲外、別の書式。スクロールと再描画は実機で確認。',
  },
  histories,
  label: ({ count, hash, saved }) => [count, hash, saved].join('/'),
  model: ({ count, hash, saved }) => {
    const pages = Array.from({ length: count }, (_, i) => i + 1);
    return pages.find((n) => hash === '#pdf-page-' + n) ?? pages.find((n) => n === saved) ?? 1;
  },
  driver: ({ count, hash, saved }, observe) => {
    let value: unknown;
    try {
      value = initialPdfPage(hash, saved, count);
    } catch (error) {
      value = { threw: String(error) };
    }
    observe('ページ', value);
  },
  check: (_, trace, expected) =>
    differs('ページ', 'ページの選択', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '前に見たページを優先',
      history: { enumerated: '7/#pdf-page-5/4' },
      law: 'ページの選択',
      corrupt: () => [{ checkpoint: 'ページ', value: 4 }],
    },
  ],
});
