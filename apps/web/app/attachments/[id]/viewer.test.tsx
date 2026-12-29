// @vitest-environment jsdom
import { NextIntlClientProvider } from 'next-intl';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { savePdfPage } from '../../../lib/pdf-page';
import ja from '../../../messages/ja.json';
import { AttachmentLink } from '../../search/attachment-link';
import { PdfViewer } from './pdf-viewer';
import { TextViewer } from './text-viewer';

const extract = vi.fn(async () => {});
vi.mock('../../../lib/pdf', () => ({
  openPdf: async () => ({
    numPages: 8,
    getPage: async (number: number) => ({
      getTextContent: async () => {
        await extract();
        if (number === 2) throw new Error();
        return { items: number === 1 ? [] : [{ str: number >= 7 ? 'Paper 42' : 'Other' }] };
      },
    }),
  }),
  pageCanvas: (_page: unknown, { width }: { width: number }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    return { canvas };
  },
}));
vi.mock('next/link', () => ({
  default: ({
    onNavigate,
    href,
    children,
  }: {
    onNavigate: () => void;
    href: string;
    children: ReactNode;
  }) => (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        onNavigate();
      }}
    >
      {children}
    </a>
  ),
}));

async function fromSearch() {
  await show(<AttachmentLink source="n" id="a" filename="demo" patterns={['paper']} />);
  const link = host.querySelector('a');
  expect(link?.getAttribute('href')).toBe('/attachments/a?source=n');
  link?.click();
  await act(async () => root.unmount());
}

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
  await fromSearch();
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

it('検索から開いて別の画面に移ったあと、戻ると最後に読んだページを開く', async () => {
  await fromSearch();
  await show(<PdfViewer id="a" url="/a" source="n" />);
  await act(async () => root.unmount());
  savePdfPage(sessionStorage, 'a', 5);
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
  await show(<PdfViewer id="a" url="/a" source="n" />);
  expect(host.querySelector('mark')).toBeNull();
  expect(scroll.mock.contexts[0]).toBe(host.querySelectorAll('canvas')[4]?.parentElement);
});

it('普通に開くと文字の取得を待たずに保存したページに戻る', async () => {
  savePdfPage(sessionStorage, 'a', 4);
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
  extract.mockImplementationOnce(() => new Promise<void>(() => {}));
  await show(<PdfViewer id="a" url="/a" source={undefined} />);
  expect(host.querySelectorAll('canvas')).toHaveLength(8);
  expect(scroll.mock.contexts[0]).toBe(host.querySelectorAll('canvas')[3]?.parentElement);
});

it('CSV の列名と一致行を文字のまま表示する', async () => {
  await fromSearch();
  await show(<TextViewer id="a" source="n" text={'item,qty\nPaper,42\n<img>,1'} />);
  expect(host.textContent).toContain('item,qty\nPaper,42\n<img>,1');
  expect(host.querySelector('img')).toBeNull();
  expect(host.querySelector('mark')?.textContent).toBe('Paper');
});

it('本文で指定したページは前に読んだページより優先する', async () => {
  savePdfPage(sessionStorage, 'a', 2);
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
  history.replaceState(null, '', '#pdf-page-5');
  try {
    await show(<PdfViewer id="a" url="/a" source={undefined} />);
    const target = host.querySelector('#pdf-page-5');
    expect(scroll.mock.contexts[0]).toBe(target);
    expect(target?.classList.contains('sm:scroll-mt-2')).toBe(true);
  } finally {
    history.replaceState(null, '', location.pathname);
  }
});

it('幅が変われば各ページの画像だけを描き直し、選択できる本文を残す', async () => {
  let change = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        change = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(358);
  await show(<PdfViewer id="a" url="/a" source={undefined} />);
  const section = host.querySelector('#pdf-page-5');
  const text = section?.querySelector('p');
  const first = section?.querySelector('canvas');
  expect(first?.width).toBe(358);
  change();
  expect(section?.querySelector('canvas')).toBe(first);
  width.mockReturnValue(760);
  change();
  expect(section?.querySelector('canvas')?.width).toBe(760);
  expect(section?.querySelector('p')).toBe(text);
});
