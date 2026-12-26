'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { openPdf, pageCanvas } from '../../../lib/pdf';
import { pageAt, readPdfPage, savePdfPage } from '../../../lib/pdf-page';
import { readingLine } from '../../../lib/toc';
import { alert, hint } from '../../styles';

/** 見えるところのどれだけ手前から描き始めるか。スクロールで追いついたときに白い紙が見えないようにする */
const PRELOAD_MARGIN = '200% 0px';

/** sessionStorage。使えない設定のブラウザーでは読むだけで例外になるので、そのときは null（ページ位置を残さない） */
function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * PDF のビューア。ページを上から順に並べ、見えるところに近づいたページから描く（何百ページでも開いた瞬間に全部は描かない）。
 * 開くのと描くのは、本文の中でめくる資料と同じ（lib/pdf.ts）。
 * 読んでいるページを同じタブに残し（lib/pdf-page.ts）、本文に戻ってから同じ添付を開き直すと、そのページから見せる
 */
export function PdfViewer({ id, url }: { id: string; url: string }) {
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
        const draws = new Map<Element, () => void>();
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
        const width = container.clientWidth * window.devicePixelRatio;
        for (let number = 1; number <= doc.numPages; number++) {
          const page = await doc.getPage(number);
          if (signal.aborted) return;
          const { canvas, draw } = pageCanvas(page, { width });
          canvas.className = 'block h-auto w-full border border-border';
          canvas.setAttribute('role', 'img');
          canvas.setAttribute('aria-label', t('page', { number, numPages: doc.numPages }));
          // 1 ページ描けなくても、ほかのページは見せる
          draws.set(canvas, () => void draw().promise.catch(() => {}));
          container.append(canvas);
          observer.observe(canvas);
        }
        setState('shown');
        // 前に読んでいたページへ送る。ページの枠は描く前から大きさを持つので、描き終えるのを待たずに位置が決まる。
        // 送ったあとから、読んでいるページを残し始める（開いた直後の 1 ページ目で、残したページを消さない）
        const storage = sessionStore();
        if (storage === null) return;
        const pages = [...container.children];
        const saved = readPdfPage(storage, id);
        if (saved !== null) pages[saved - 1]?.scrollIntoView();
        let frame = 0;
        let last = saved ?? 1;
        const save = () => {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => {
            // 画面の中を移って離れる途中（ページがもう外れている）なら測らない
            if (!container.isConnected) return;
            const tops = pages.map((page) => page.getBoundingClientRect().top);
            const reading = pageAt(tops, readingLine(0, window.innerHeight));
            if (reading === last) return;
            last = reading;
            savePdfPage(storage, id, reading);
          });
        };
        window.addEventListener('scroll', save, { passive: true, signal });
        signal.addEventListener('abort', () => cancelAnimationFrame(frame));
      } catch {
        if (!signal.aborted) setState('failed');
      }
    })();
    return () => {
      stop.abort();
      container.replaceChildren();
    };
  }, [id, url, t]);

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
