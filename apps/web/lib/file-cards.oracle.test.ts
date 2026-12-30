// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import type { AttachmentDetail } from './api';
import { withFileCards } from './file-cards';

const t = wordsIn('BodyCards');
const id = '0190c3a2-1111-7000-8000-00000000000a';
const url = `/files/${id}/demo.pdf`;
const anchor = `<a href="${url}">資料</a>`;
const other = '0190c3a2-1111-7000-8000-00000000000b';
const forms = {
  embed: `<p class="file-embed-slot">${anchor}</p>`,
  card: `<p class="file-card-slot">${anchor}</p>`,
  inline: `<p>参照 ${anchor}</p>`,
};
const pdf: AttachmentDetail = {
  id,
  url,
  filename: 'demo.pdf',
  contentType: 'application/pdf',
  size: 200,
  dimensions: null,
  preview: null,
  content: {
    status: 'read',
    hasText: true,
    truncated: false,
    pdf: { pageCount: 5, coverUrl: `${url}?variant=cover`, coverWidth: 480, coverHeight: 679 },
  },
};
const examples = {
  pdf,
  pair: pdf,
  html: { ...pdf, contentType: 'text/html', content: null },
  pending: { ...pdf, content: { status: 'pending' } },
  office: {
    ...pdf,
    contentType: 'application/msword',
    content: null,
    preview: {
      status: 'ready',
      pdfUrl: url,
      pageCount: 5,
      coverUrl: url,
      coverWidth: 480,
      coverHeight: 679,
    },
  },
  missing: null,
} satisfies Record<string, AttachmentDetail | null>;
const histories = Object.entries(forms).flatMap(([shape, html]) =>
  Object.entries(examples)
    .filter(([kind]) => kind !== 'pair' || shape === 'card')
    .flatMap(([kind, file]) =>
      [undefined, 'n', 'm'].map((source) => ({ shape, html, kind, file, source })),
    ),
);
oracleProperty({
  id: 'attachment-links',
  owns: [
    'lib/file-cards.ts#withFileCards',
    'lib/file-cards.ts#fillFileCards',
    'lib/file-cards.ts#fileCard',
    'lib/file-cards.ts#slides',
    'lib/file-cards.ts#embedMeta',
  ],
  law: {
    statement:
      '本文の資料は埋め込み・カード・行内のどこから開いても同じ掲載元に戻れる。HTMLや元ファイルのURLには掲載元を足さない。',
    authority: '#342 N09',
    limits:
      'PDF、変換済みWord、HTML、準備中、取得不可の3つの表示方法と出典の有無、表示名、同名カード2件の番号。',
  },
  histories,
  label: ({ shape, kind, source }) => [shape, kind, source].join('/'),
  model: ({ kind, source, shape }) => {
    if (kind === 'missing' || kind === 'pending') return { links: [url], labels: [], numbers: [] };
    const hasMeta = kind === 'html' ? shape !== 'inline' : shape === 'embed';
    const labels = hasMeta ? ['資料', '大きく表示'] : [];
    const link = (attachment: string) =>
      `/attachments/${attachment}${source && kind !== 'html' ? `?source=${source}` : ''}`;
    if (kind === 'pair')
      return { links: [link(id), link(other)], labels, numbers: ['添付1', '添付2'] };
    return { links: hasMeta ? [link(id), url] : [link(id)], labels, numbers: [] };
  },
  driver: async ({ file, kind, html, source }, observe) => {
    try {
      const markup = kind === 'pair' ? html + html.replace(id, other) : html;
      const body = await withFileCards(
        markup,
        async (key) => (key === other ? { ...pdf, id: other, url: url.replace(id, other) } : file),
        t,
        'ja',
        source,
      );
      const root = document.createElement('div');
      root.innerHTML = body;
      observe('表示', {
        links: [...root.querySelectorAll('a')].map((a) => a.getAttribute('href')),
        labels: [...root.querySelectorAll('.embed-label, .embed-meta a:not([download])')].map(
          (el) => el.textContent,
        ),
        numbers: root.textContent.match(/添付[0-9]+/g) ?? [],
      });
    } catch (error) {
      observe('表示', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('表示', '資料の行き先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '元のノートが消える',
      history: { enumerated: 'embed/pdf/n' },
      law: '資料の行き先',
      corrupt: () => [
        {
          checkpoint: '表示',
          value: {
            links: [`/attachments/${id}`, url],
            labels: ['資料', '大きく表示'],
            numbers: [],
          },
        },
      ],
    },
  ],
});
