import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';
import { monthRows } from '../../lib/insights-display';
import { MonthBars } from './month-bars';

/** 棒ごとの、棒の上に付けた数（付けなければ空）。棒を出さない月は null */
const barsOf = (readers: number[]) => {
  const months = readers.map((count, i) => ({
    month: `2026-${String(i + 1).padStart(2, '0')}-01`,
    readers: count,
    aiReferences: 0,
  }));
  const rows = monthRows(months, wordsIn('MonthRow'), 'ja');
  const html = renderToStaticMarkup(
    <WithMessages>
      <MonthBars rows={rows} />
    </WithMessages>,
  );
  return html
    .split('<li')
    .slice(1)
    .map((bar) =>
      bar.includes('height:') ? (/tabular-nums">([^<]*)</.exec(bar)?.[1] ?? '') : null,
    );
};

it.each([
  ['前の月がいちばん多ければ、その月と今月', [2, 5, 0, 3], ['', '5', null, '3']],
  ['今月がいちばん多ければ、今月だけ', [2, 0, 5], ['', null, '5']],
  ['いちばん多い月がいくつもあれば、初めの月と今月', [5, 5, 1], ['5', '', '1']],
  ['今月がまだ 0 人なら、いちばん多い月だけ', [2, 5, 0], ['', '5', null]],
  ['だれにも読まれていなければ、棒も数も出さない', [0, 0], [null, null]],
])('月の棒の上の数は、%s に付ける', (_, readers, bars) => {
  expect(barsOf(readers)).toEqual(bars);
});
