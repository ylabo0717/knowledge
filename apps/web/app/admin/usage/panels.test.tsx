import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { PeoplePerCount } from './panels';

it.each(['daysUsed', 'reads', 'published'] as const)(
  '%s は数えた期間と、実測の 0 を棒と表に残す',
  (counted) => {
    const [from, to] = ['2025-12-28', '2026-12-27'];
    const bin = { min: 0, max: 0 };
    const counts = { from, to, bins: [{ ...bin, people: 0 }], topTenth: null };
    const html = renderToStaticMarkup(
      <WithMessages>
        <PeoplePerCount
          title="内訳"
          counted={counted}
          distribution={{
            recordedSince: '2024-12-01',
            people: 0,
            recent: { from, to, segments: [] },
            daysUsed: { from, to, bins: [{ ...bin, registeredBefore: 0, registeredWithin: 0 }] },
            reads: counts,
            published: counts,
          }}
        />
      </WithMessages>,
    );
    expect(html).toContain('2025/12/28〜2026/12/27');
    expect(html).toContain('登録した 0人');
    expect(html).toMatch(/<figure.*<table.*>0人<\/td>/);
  },
);
