import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { initialPdfPage, pdfPageStep, pdfPositionAt } from './pdf-page';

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

const line = 130;
const positions = [];
positions.push(
  { label: 'ページなし', width: 358, rendered: 358, rects: [], expected: null },
  { label: '高さなし', width: 358, rendered: 358, rects: [{ top: 0, height: 0 }], expected: null },
);
for (const width of [358, 760]) {
  for (const page of [1, 3, 5]) {
    for (const ratio of [0, 0.25, 0.75]) {
      const height = width === 358 ? 200 : 400;
      const rects = Array.from({ length: 5 }, (_, i) => ({
        top: line + (i + 1 - page - ratio) * height,
        height,
      }));
      positions.push({
        label: ['再描画後', width, page, ratio].join('/'),
        width,
        rendered: width,
        rects,
        expected: { page, ratio },
      });
      positions.push({
        label: ['再描画前', width, page, ratio].join('/'),
        width,
        rendered: width === 358 ? 760 : 358,
        rects,
        expected: null,
      });
    }
  }
}

oracleProperty({
  id: 'pdf-scroll',
  owns: ['lib/pdf-page.ts#pdfPositionAt'],
  law: {
    statement:
      '幅の変更から再描画までの間は位置を記録しない。再描画後は読んでいるページとその中の位置を記録する。',
    authority: '#342 N19・viewer.test.tsx のスクロール直後の回転',
    limits:
      '縦と横の2幅、5ページ中の先頭・中間・末尾、ページの上端と途中。ページがない場合と高さがない場合。',
  },
  histories: positions,
  label: ({ label }) => label,
  model: ({ expected }) => expected,
  driver: ({ width, rendered, rects }, observe) => {
    let value: unknown;
    try {
      value = pdfPositionAt(rects, line, width, rendered);
    } catch (error) {
      value = { threw: String(error) };
    }
    observe('位置', value);
  },
  check: (_, trace, expected) =>
    differs('位置', '描き直し中の測定を除く', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '横向きの配置を縦向きでのスクロールとして保存',
      history: { enumerated: '再描画前/760/3/0.25' },
      law: '描き直し中の測定を除く',
      corrupt: () => [{ checkpoint: '位置', value: { page: 3, ratio: 0.25 } }],
    },
  ],
});

const turns = ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', ' ', 'ArrowDown', 'Home'].flatMap(
  (key) =>
    ['plain', 'ctrlKey', 'shiftKey', 'altKey', 'metaKey'].map((modifier) => ({ key, modifier })),
);

oracleProperty({
  id: 'embedded-pdf-keys',
  owns: ['lib/pdf-page.ts#pdfPageStep'],
  law: {
    statement:
      '資料内の左右と PageUp・PageDown だけでめくり、修飾キーやスペースはブラウザーに任せる。',
    authority: '#342 N07',
    limits: '単独キーと修飾キー各1個。フォーカスと端のページは画面で確認。',
  },
  histories: turns,
  label: ({ key, modifier }) => [modifier, key].join('/'),
  model: ({ key, modifier }) =>
    modifier !== 'plain'
      ? 0
      : ['ArrowLeft', 'PageUp'].includes(key)
        ? -1
        : ['ArrowRight', 'PageDown'].includes(key)
          ? 1
          : 0,
  driver: ({ key, modifier }, observe) =>
    observe(
      '移動',
      pdfPageStep({
        key,
        ctrlKey: modifier === 'ctrlKey',
        altKey: modifier === 'altKey',
        shiftKey: modifier === 'shiftKey',
        metaKey: modifier === 'metaKey',
      }),
    ),
  check: (_, trace, expected) => differs('移動', 'ページ送り', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'PageDown を無視',
      history: { enumerated: 'plain/PageDown' },
      law: 'ページ送り',
      corrupt: () => [{ checkpoint: '移動', value: 0 }],
    },
  ],
});
