import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { PeoplePerCount } from './panels';

const to = '2026-12-27';
function show(
  counted: 'daysUsed' | 'reads' | 'published',
  recordedSince: string | null,
  from: string,
) {
  const bin = { min: 0, max: 0 };
  const counts = { from, to, bins: [{ ...bin, people: 0 }], topTenth: null };
  return renderToStaticMarkup(
    <WithMessages>
      <PeoplePerCount
        title="内訳"
        counted={counted}
        distribution={{
          recordedSince,
          people: 0,
          recent: { from: '2026-11-30', to, segments: [] },
          daysUsed: { from, to, bins: [{ ...bin, registeredBefore: 0, registeredWithin: 0 }] },
          reads: counts,
          published: counts,
        }}
      />
    </WithMessages>,
  );
}

it.each(['daysUsed', 'reads', 'published'] as const)(
  '%s の記録が始まる前は登録者数・棒・表の代わりに記録開始日を示す',
  (counted) => {
    const html = show(counted, '2026-12-28', to);
    expect(html).toContain('2026/12/27までの記録はありません。記録開始は2026/12/28です。');
    expect(html).not.toMatch(/登録した|<figure|<table|0人/);
    expect(show(counted, null, to)).not.toMatch(/登録した|<figure|<table|0人/);
  },
);

it.each(['daysUsed', 'reads', 'published'] as const)(
  '%s の集計できた期間と実測の 0 を棒と表に残す',
  (counted) => {
    for (const [since, from, range] of [
      ['2026-12-26', '2026-12-26', '2026/12/26〜12/27'],
      ['2024-12-01', '2025-12-28', '2025/12/28〜2026/12/27'],
    ] as const) {
      const html = show(counted, since, from);
      expect(html).toContain(range);
      expect(html).toContain('登録した 0人');
      expect(html).toContain('<figure');
      expect(html).toMatch(/<table.*>0人<\/td>/);
    }
  },
);
