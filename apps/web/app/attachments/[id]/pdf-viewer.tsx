'use client';

import { useTranslations } from 'next-intl';
import type { PDFPageProxy } from 'pdfjs-dist';
import { useEffect, useRef, useState } from 'react';
import { openPdf, pageCanvas } from '../../../lib/pdf';
import {
  initialPdfPage,
  pdfPositionAt,
  readPdfPage,
  savePdfPage,
  sessionStore,
} from '../../../lib/pdf-page';
import { highlightParts } from '../../../lib/search-display';
import { readingLine } from '../../../lib/toc';
import { takeAttachmentPatterns } from '../../search/attachment-link';
import { alert, hint, searchMark, textLink } from '../../styles';

/** 見えるところのどれだけ手前から描き始めるか。スクロールで追いついたときに白い紙が見えないようにする */
const PRELOAD_MARGIN = '200% 0px';

/**
 * PDF のビューア。ページを上から順に並べ、見えるところに近づいたページから描く（何百ページでも開いた瞬間に全部は描かない）。
 * 開くのと描くのは、本文の中でめくる資料と同じ（lib/pdf.ts）。
 * 読んでいるページを同じタブに残し（lib/pdf-page.ts）、本文に戻ってから同じ添付を開き直すと、そのページから見せる。
 * #pdf-page-N で指定したページは前に読んだページより優先する。幅が変われば表示位置を保って描き直す。
 */
export function PdfViewer({
  id,
  url,
  source,
}: {
  id: string;
  url: string;
  source: string | undefined;
}) {
  const t = useTranslations('AttachmentViewer');
  const pagesRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');

  useEffect(() => {
    const container = pagesRef.current;
    if (container === null) return;
    const stop = new AbortController();
    const { signal } = stop;
    void (async () => {
      try {
        const doc = await openPdf(url, signal);
        if (signal.aborted) return;
        const draws = new WeakMap<Element, () => void>();
        const observer = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              observer.unobserve(entry.target);
              draws.get(entry.target)?.();
            }
          },
          { rootMargin: PRELOAD_MARGIN },
        );
        signal.addEventListener('abort', () => observer.disconnect());
        let width = container.clientWidth * window.devicePixelRatio;
        const render = (page: PDFPageProxy, number: number) => {
          const { canvas, draw } = pageCanvas(page, { width });
          canvas.className = 'block h-auto w-full border border-border';
          canvas.setAttribute('role', 'img');
          canvas.setAttribute('aria-label', t('page', { number, numPages: doc.numPages }));
          // 1ページ描けなくても、ほかのページは見せる。
          draws.set(canvas, () => void draw().promise.catch(() => {}));
          observer.observe(canvas);
          return canvas;
        };
        const patterns = takeAttachmentPatterns(source, id);
        const sheets: { page: PDFPageProxy; section: HTMLElement; number: number }[] = [];
        const matches: { section: HTMLElement; number: number }[] = [];
        for (let number = 1; number <= doc.numPages; number++) {
          const page = await doc.getPage(number);
          if (signal.aborted) return;
          const section = document.createElement('section');
          section.id = `pdf-page-${number}`;
          // ヘッダーが上に残る幅では、全体のスクロール余白（4rem）に足りない分だけ足す。
          section.className = 'min-w-0 sm:scroll-mt-2';
          section.append(render(page, number));
          container.append(section);
          sheets.push({ page, section, number });
        }
        let restore = () => {};
        if (typeof ResizeObserver !== 'undefined') {
          const resize = new ResizeObserver(() => {
            const next = container.clientWidth * window.devicePixelRatio;
            if (next === 0 || signal.aborted) return;
            if (next !== width) {
              width = next;
              observer.disconnect();
              for (const { section, page, number } of sheets) {
                section.querySelector('canvas')?.replaceWith(render(page, number));
              }
            }
            // 拡大率が変わると、画像の画素数は同じでもページの表示幅が変わる。
            restore();
          });
          resize.observe(container);
          signal.addEventListener('abort', () => resize.disconnect());
        }
        if (!patterns.length) {
          setState('shown');
          restore = restorePosition(container, id, signal);
        }
        for (const { page, section, number } of sheets) {
          const content = await page.getTextContent().catch(() => null);
          if (signal.aborted) return;
          const text = content?.items
            .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
            .join('')
            .replaceAll('\u0000', '')
            .trim();
          const transcript = document.createElement('p');
          transcript.className = 'wrap-anywhere whitespace-pre-wrap';
          if (!text) {
            transcript.className = hint;
            transcript.textContent = t(content ? 'noText' : 'textFailed');
          } else {
            for (const part of highlightParts(text, patterns)) {
              if (!part.mark) {
                transcript.append(part.text);
                continue;
              }
              const mark = document.createElement('mark');
              mark.className = searchMark;
              mark.textContent = part.text;
              transcript.append(mark);
            }
            if (transcript.querySelector('mark')) matches.push({ section, number });
          }
          section.append(transcript);
        }
        for (const [index, { section, number }] of matches.entries()) {
          const links = document.createElement('div');
          links.className = 'flex flex-wrap items-center gap-3 text-meta';
          links.append(t('page', { number, numPages: doc.numPages }));
          for (const offset of [-1, 1]) {
            const target = matches[index + offset];
            if (!target) continue;
            const link = document.createElement('a');
            link.href = `#${target.section.id}`;
            link.className = textLink;
            link.textContent = t(offset < 0 ? 'previousMatch' : 'nextMatch');
            links.append(link);
          }
          section.prepend(links);
        }
        if (patterns.length) {
          setState('shown');
          restore = restorePosition(container, id, signal, matches[0]?.section);
        }
      } catch {
        if (!signal.aborted) setState('failed');
      }
    })();
    return () => {
      stop.abort();
      container.replaceChildren();
    };
  }, [id, url, source, t]);

  return (
    <>
      {state === 'loading' && <p className={hint}>{t('opening')}</p>}
      {state === 'failed' && (
        <p className={alert} role="alert">
          {t('failed')}
        </p>
      )}
      <div ref={pagesRef} className="grid gap-4" />
    </>
  );
}

function restorePosition(
  container: HTMLElement,
  id: string,
  signal: AbortSignal,
  match?: HTMLElement,
) {
  const pages = [...container.children];
  const storage = sessionStore();
  const saved = storage && readPdfPage(storage, id);
  let last = match ? pages.indexOf(match) + 1 : initialPdfPage(location.hash, saved, pages.length);
  if (last > 1 || location.hash || match) pages[last - 1]?.scrollIntoView();
  if (storage && saved !== last) savePdfPage(storage, id, last);
  let frame = 0;
  let renderedWidth = typeof ResizeObserver === 'undefined' ? undefined : container.clientWidth;
  const measure = () =>
    pdfPositionAt(
      pages.map((page) => page.getBoundingClientRect()),
      readingLine(0, window.innerHeight),
      container.clientWidth,
      renderedWidth ?? container.clientWidth,
    );
  let ratio = measure()?.ratio ?? 0;
  const save = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      // 画面の中を移って離れる途中（ページがもう外れている）なら測らない
      if (!container.isConnected) return;
      const position = measure();
      if (!position) return;
      ratio = position.ratio;
      if (position.page === last) return;
      last = position.page;
      if (storage) savePdfPage(storage, id, last);
    });
  };
  window.addEventListener('scroll', save, { passive: true, signal });
  signal.addEventListener('abort', () => cancelAnimationFrame(frame));
  return () => {
    if (renderedWidth === container.clientWidth) return;
    renderedWidth = container.clientWidth;
    const rect = pages[last - 1]?.getBoundingClientRect();
    if (rect && window.scrollY > 0)
      window.scrollBy(0, rect.top + ratio * rect.height - readingLine(0, window.innerHeight));
  };
}
