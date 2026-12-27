// @vitest-environment jsdom
import { NextIntlClientProvider } from 'next-intl';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { savePdfPage } from '../../../lib/pdf-page';
import ja from '../../../messages/ja.json';
import { PdfViewer } from './pdf-viewer';
import { TextViewer } from './text-viewer';

vi.mock('../../../lib/pdf', () => ({
  openPdf: async () => ({
    numPages: 8,
    getPage: async (number: number) => ({
      getTextContent: async () => {
        if (number === 2) throw new Error();
        return { items: number === 1 ? [] : [{ str: number >= 7 ? 'Paper 42' : 'Other' }] };
      },
    }),
  }),
  pageCanvas: () => ({ canvas: document.createElement('canvas') }),
}));
vi.mock('../../search/attachment-link', () => ({
  attachmentPatterns: (source?: string) => (source ? ['paper'] : []),
}));

const host = document.createElement('div');
document.body.append(host);
let root: ReturnType<typeof createRoot>;
async function show(child: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  root = createRoot(host);
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="ja" messages={ja}>
        {child}
      </NextIntlClientProvider>,
    ),
  );
}
afterEach(async () => {
  await act(async () => root.unmount());
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('検索からは保存位置より最初の一致を優先し、前後の一致ページと選べる本文を示す', async () => {
  savePdfPage(sessionStorage, 'a', 4);
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
  await show(<PdfViewer id="a" url="/a" source="n" />);
  const pages = host.querySelectorAll('canvas');
  expect(scroll.mock.contexts[0]).toBe(pages[6]?.parentElement);
  expect(host.querySelectorAll('mark')).toHaveLength(2);
  expect(host.textContent).toContain('Paper 42');
  expect(host.textContent).toContain(ja.AttachmentViewer.noText);
  expect(host.textContent).toContain(ja.AttachmentViewer.textFailed);
  const links = [...host.querySelectorAll('a')];
  expect(links.map((link) => document.querySelector(link.hash)?.querySelector('canvas'))).toEqual([
    pages[7],
    pages[6],
  ]);
});

it('普通に開くと保存したページに戻る', async () => {
  savePdfPage(sessionStorage, 'a', 4);
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
  await show(<PdfViewer id="a" url="/a" source={undefined} />);
  expect(scroll.mock.contexts[0]).toBe(host.querySelectorAll('canvas')[3]?.parentElement);
});

it('CSV の列名と一致行を文字のまま表示する', async () => {
  await show(<TextViewer id="a" source="n" text={'item,qty\nPaper,42\n<img>,1'} />);
  expect(host.textContent).toContain('item,qty\nPaper,42\n<img>,1');
  expect(host.querySelector('img')).toBeNull();
  expect(host.querySelector('mark')?.textContent).toBe('Paper');
});
