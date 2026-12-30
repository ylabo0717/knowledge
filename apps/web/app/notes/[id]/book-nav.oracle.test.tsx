// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { BookPager } from './book-nav';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
const notes = [90, 42, 81].map((number) => ({
  id: 'n-' + number,
  number,
  title: '解説',
  status: 'normal' as const,
}));
oracleProperty({
  id: 'book-pager-identity',
  owns: ['app/notes/[id]/book-nav.tsx#BookPager', 'app/notes/[id]/book-nav.tsx#PagerLink'],
  law: {
    statement: '同名の章でも、各リンクの番号・見出しと移動先が一致する。',
    authority: '#348 O11',
    limits: '章3件、先頭・途中・末尾と見出しの全配置。',
  },
  histories: [0, 1, 2].flatMap((index) =>
    Array.from({ length: 8 }, (_, mask) => ({ index, mask })),
  ),
  label: ({ index, mask }) => `${index}・${mask}`,
  model: ({ index, mask }) => {
    let section = '';
    return [90, 42, 81].flatMap((n, i) => {
      if (mask & (1 << i)) section = '部' + i;
      return Math.abs(i - index) === 1 ? [[`/notes/n-${n}?book=b`, section, `#${n}`, true]] : [];
    });
  },
  driver: ({ index, mask }, observe) => {
    const headings = notes.flatMap(({ id }, i) =>
      mask & (1 << i) ? [{ noteId: id, title: '部' + i }] : [],
    );
    let html: string;
    try {
      html = renderToStaticMarkup(
        <WithMessages>
          <BookPager book={{ id: 'b', title: '教材', emoji: null, notes, index, headings }} />
        </WithMessages>,
      );
    } catch (error) {
      observe('前後', String(error));
      return;
    }
    const doc = new DOMParser().parseFromString(html, 'text/html');
    observe(
      '前後',
      Array.from(doc.links, (a) => [
        a.getAttribute('href'),
        a.textContent.match(/部\d/)?.[0] ?? '',
        a.textContent.match(/#\d+/)?.[0] ?? '',
        a.textContent.includes('解説'),
      ]),
    );
  },
  check: (_, trace, expected) => differs('前後', '移動先の識別', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '題だけで行き先が分からない',
      history: { enumerated: '1・5' },
      law: '移動先の識別',
      corrupt: () => [
        {
          checkpoint: '前後',
          value: [
            ['/notes/n-90?book=b', '', ''],
            ['/notes/n-81?book=b', '', ''],
          ],
        },
      ],
    },
  ],
});
