// @vitest-environment jsdom
import { createTranslator } from 'next-intl';
import type { ReactNode } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import ja from '../../../messages/ja.json';
import AttachmentPage from './page';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  text: vi.fn(),
  forPage: vi.fn((_path: string, value: unknown) => value),
}));
vi.mock('../../../lib/api-server', () => ({
  serverApi: async () => ({ attachments: api }),
  forPage: api.forPage,
  sectionForPage: api.forPage,
}));
vi.mock('../../../lib/page-title', () => ({}));
vi.mock('../../../i18n/client-messages', () => ({
  ClientMessages: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../skeleton-when-slow', () => ({
  SkeletonWhenSlow: ({ content }: { content: ReactNode }) => content,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: 'Attachment' | 'BodyCards' | 'Common') =>
    createTranslator({ locale: 'ja', messages: ja, namespace }),
}));

async function open(source: string | string[], status = 'read') {
  api.forPage.mockClear();
  api.get.mockResolvedValue({
    id: 'a',
    filename: 'a.csv',
    url: '/files/a',
    contentType: 'text/plain',
    size: 20,
    content: { status, pdf: null },
    preview: null,
  });
  const stream = await renderToReadableStream(
    <AttachmentPage
      params={Promise.resolve({ id: 'a' })}
      searchParams={Promise.resolve({ source })}
    />,
  );
  document.body.innerHTML = await new Response(stream).text();
}
it('共有 URL から元のノートに戻れ、先頭だけの表示を知らせる', async () => {
  api.text.mockResolvedValue({
    content: { status: 'read', text: 'item,qty', nextOffset: 8, truncated: false },
  });
  await open('note-1');
  expect(api.forPage.mock.calls[0]?.[0]).toBe('/attachments/a?source=note-1');
  expect(document.querySelector('a[href="/notes/note-1"]')?.textContent).toBe(ja.Attachment.source);
  expect(document.body.textContent).toContain(ja.Attachment.partial);
});
it('一時的な失敗は同じ出典のまま読み直せる', async () => {
  api.text.mockResolvedValue(null);
  await open('n');
  expect(document.querySelector('a[href="/attachments/a?source=n"]')).not.toBeNull();
});
it.each([
  ['pending', ja.Attachment.textPending],
  ['unreadable', ja.Attachment.previewUnavailable],
])('不正な出典を除き、状態 %s を知らせる', async (status, message) => {
  await open('../admin', status);
  expect(document.body.textContent).toContain(message);
  expect(document.body.textContent).not.toContain(ja.Attachment.source);
});
