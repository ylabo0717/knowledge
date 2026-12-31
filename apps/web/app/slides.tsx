'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/ui/button';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  MaximizeIcon,
  RefreshIcon,
  XIcon,
} from '../components/ui/icons';
import { openPdf, pageCanvas } from '../lib/pdf';
import { pdfPageStep, readPdfPage, savePdfPage, sessionStore } from '../lib/pdf-page';
import { SlideLink } from './slide-link';

/** 枠が見えるところのどれだけ手前から PDF を読むか。送って追いついたときに、読み終えていることが多い */
const PRELOAD_MARGIN = '100% 0px';

/** frame が見えるところに近いか */
function useNear(frame: HTMLElement): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)?.isIntersecting === true),
      { rootMargin: PRELOAD_MARGIN },
    );
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame]);
  return near;
}

/** 要素の中の大きさ（CSS の画素）。まだ測っていないか、隠れていて大きさがなければ null */
function useInnerSize(element: HTMLElement | null) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    if (element === null) return;
    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = element;
      setSize((before) => {
        if (width === 0 || height === 0) return null;
        return before?.width === width && before.height === height ? before : { width, height };
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return size;
}

/**
 * url の PDF の number ページを、stage に収まる大きさで描いて holder に置く。PDF は near の間だけ開いておき、離れたら片付ける
 * （資料の多い記事でも、読んでいる所の分だけを持つ）。描き終えるまで前の絵を残し、続けてめくったら途中のページは描くのをやめる。
 * drawn は絵の出ているページ（なければ null）。開けないか描けなければ failed になり、retry で開き直す
 */
function usePdfPage(
  url: string,
  number: number,
  near: boolean,
  stage: HTMLElement | null,
  holder: RefObject<HTMLElement | null>,
  labelOf: (number: number) => string,
) {
  const [opened, setOpened] = useState<{ doc: PDFDocumentProxy; signal: AbortSignal } | null>(null);
  const [drawn, setDrawn] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const size = useInnerSize(stage);

  useEffect(() => {
    if (!near || failed) return;
    const stop = new AbortController();
    const { signal } = stop;
    openPdf(url, signal).then(
      (doc) => !signal.aborted && setOpened({ doc, signal }),
      () => !signal.aborted && setFailed(true),
    );
    return () => {
      stop.abort();
      setOpened(null);
      setDrawn(null);
      holder.current?.replaceChildren();
    };
  }, [url, near, failed, holder]);

  const show = useEffectEvent((canvas: HTMLCanvasElement, page: number) => {
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', labelOf(page));
    holder.current?.replaceChildren(canvas);
    setDrawn(page);
  });
  useEffect(() => {
    if (opened === null || size === null) return;
    const { doc, signal } = opened;
    let stopped = false;
    let drawing: RenderTask | null = null;
    void (async () => {
      try {
        const page = await doc.getPage(number);
        if (stopped) return;
        const ratio = window.devicePixelRatio;
        const { canvas, draw } = pageCanvas(page, {
          width: size.width * ratio,
          height: size.height * ratio,
        });
        drawing = draw();
        await drawing.promise;
        // 画像の多い資料を何十ページもめくっても、描き終えたページの画像を溜めない
        page.cleanup();
        if (!stopped) show(canvas, number);
      } catch {
        // PDF を片付けても断られるので、失敗と見分ける
        if (!stopped && !signal.aborted) setFailed(true);
      }
    })();
    return () => {
      stopped = true;
      drawing?.cancel();
    };
  }, [opened, number, size]);

  return { drawn, failed, retry: () => setFailed(false) };
}

/** frame を全画面にしているか */
function useFullscreen(frame: HTMLElement): boolean {
  const [full, setFull] = useState(false);
  useEffect(() => {
    const update = () => setFull(document.fullscreenElement === frame);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, [frame]);
  return full;
}

/**
 * 本文の中の資料（lib/file-cards.ts の slides が書いた枠）を、その場でめくれるようにする。「前へ」「次へ」と、
 * 枠の中にフォーカスがある間の左右の矢印か PageUp・PageDown でめくり、「全画面」で画面いっぱいに見せる（できないブラウザーでは出さない。
 * 「大きく表示」のビューアで代える）。枠の高さは 1 ページ目の縦横で決め、縦横の違うページは中に収めるので、めくっても下の文章は動かない
 */
export function Slides({ frame }: { frame: HTMLElement }) {
  const t = useTranslations('BodyCards.slides');
  const locale = useLocale();
  const { pdf: url = '', pages } = frame.dataset;
  const pageCount = Number(pages);
  const stage = frame.querySelector<HTMLElement>('.slides-stage');
  const controls = frame.querySelector('.slides-controls');
  const link = frame.querySelector<HTMLAnchorElement>('.embed-meta a[href^="/attachments/"]');
  const holder = useRef<HTMLDivElement>(null);
  const [number, setNumber] = useState(1);
  const full = useFullscreen(frame);
  const labelOf = (page: number) => t('page', { number: page, pageCount });
  const { drawn, failed, retry } = usePdfPage(url, number, useNear(frame), stage, holder, labelOf);

  useEffect(() => {
    if (!link) return;
    link.setAttribute('href', `${link.pathname}${link.search}#pdf-page-${number}`);
    const remember = (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const id = link.pathname.slice('/attachments/'.length);
      const storage = sessionStore();
      if (storage) savePdfPage(storage, id, number);
      history.replaceState(
        {
          ...history.state,
          slide: {
            id,
            index: [...document.querySelectorAll('.slides')].indexOf(frame),
            top: frame.getBoundingClientRect().top,
          },
        },
        '',
      );
    };
    link.addEventListener('click', remember);
    return () => link.removeEventListener('click', remember);
  }, [frame, link, number]);

  useEffect(() => {
    const restore = () => {
      const saved = history.state?.slide;
      if (!saved || document.querySelectorAll('.slides')[saved.index] !== frame) return;
      if (link?.pathname !== `/attachments/${saved.id}`) return;
      const storage = sessionStore();
      if (storage) setNumber(Math.min(pageCount, readPdfPage(storage, saved.id) ?? 1));
      history.replaceState({ ...history.state, slide: null }, '');
      window.scrollBy(0, frame.getBoundingClientRect().top - saved.top);
    };
    restore();
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, [frame, link, pageCount]);

  const turn = (step: number) => setNumber((page) => Math.min(Math.max(page + step, 1), pageCount));
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const step = pdfPageStep(event);
    if (step === 0) return;
    event.preventDefault();
    turn(step);
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKeyDown(event);
    // 操作ボタンはポータル内にあり、バブリングではプレビューが先にキーを受け取る。枠で先にページ送りを引き受ける。
    frame.addEventListener('keydown', listen, true);
    return () => frame.removeEventListener('keydown', listen, true);
  }, [frame]);

  if (stage === null || controls === null) return null;
  return (
    <>
      {createPortal(
        <>
          <div ref={holder} />
          {/* 1 ページ目は、描き終えるまで表紙の画像で見せている */}
          {!failed && number !== (drawn ?? 1) && (
            <p className="slides-loading" lang={locale}>
              {t('loading')}
            </p>
          )}
          {failed && (
            <div role="alert" className="slides-failed" lang={locale}>
              <p>{t('failed')}</p>
              <Button
                size="small"
                onClick={() => {
                  // このボタンは消えるので、続けて矢印のキーでめくれる所へフォーカスを移す
                  stage.focus({ preventScroll: true });
                  retry();
                }}
              >
                <RefreshIcon />
                {t('retry')}
              </Button>
            </div>
          )}
        </>,
        stage,
      )}
      {createPortal(
        // 狭い欄では、1 行に収めるためアイコンだけを見せる（文字は読み上げだけにする）。文字を大きくしていて収まらなければ折り返す
        <div className="@container" lang={locale}>
          <div className="flex flex-wrap items-center gap-2 @max-xs:gap-1">
            <Button
              size="small"
              className="touch-manipulation @max-md:pr-2.5"
              aria-keyshortcuts="ArrowLeft PageUp"
              title={pageCount > 1 ? t('keys') : undefined}
              disabled={number === 1}
              onClick={() => turn(-1)}
            >
              <ArrowLeftIcon />
              <span className="@max-md:sr-only">{t('previous')}</span>
            </Button>
            <Button
              size="small"
              className="touch-manipulation @max-md:px-2.5"
              aria-keyshortcuts="ArrowRight PageDown"
              title={pageCount > 1 ? t('keys') : undefined}
              disabled={number === pageCount}
              onClick={() => turn(1)}
            >
              <span className="@max-md:sr-only">{t('next')}</span>
              <ArrowRightIcon />
            </Button>
            <span className="grid whitespace-nowrap text-meta text-muted tabular-nums *:col-start-1 *:row-start-1">
              {/* 最後のページの分の幅を先に空け、桁が増えても折り返す所を変えない（変わると下の文章が動く） */}
              <span aria-hidden="true" className="invisible">
                {labelOf(pageCount)}
              </span>
              <span role="status">{labelOf(number)}</span>
            </span>
            {link && <SlideLink link={link} number={number} drawn={drawn} failed={failed} />}
            {document.fullscreenEnabled && (
              <Button
                size="small"
                className={`@max-lg:pr-2.5 ${link ? '' : 'ml-auto'}`}
                onClick={() => {
                  void (full ? document.exitFullscreen() : frame.requestFullscreen());
                }}
              >
                {full ? <XIcon /> : <MaximizeIcon />}
                <span className="@max-lg:sr-only">{t(full ? 'exitFullscreen' : 'fullscreen')}</span>
              </Button>
            )}
          </div>
          {pageCount > 1 && <p className="sr-only">{t('keys')}</p>}
        </div>,
        controls,
      )}
    </>
  );
}
