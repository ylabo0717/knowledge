'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '../../../components/ui/dialog';
import { MaximizeIcon, XIcon, ZoomInIcon, ZoomOutIcon } from '../../../components/ui/icons';
import {
  fitScale,
  keepCenter,
  type Size,
  scaleOf,
  type Zoom,
  zoomIn,
  zoomOut,
} from '../../../lib/figure-zoom';
import { actions, alert, hint } from '../../styles';

/** 拡大して見せる図。画像は本文と同じ URL で読み、Mermaid の図は本文の SVG（公開時に無害化したもの）を写す */
export type ZoomFigure =
  { kind: 'image'; src: string; alt: string } | { kind: 'diagram'; svg: string };

/** 拡大を開いた図 */
export interface ZoomTarget {
  /** 図の「拡大」のボタン。閉じたらここへフォーカスを戻す */
  trigger: HTMLElement;
  title: string;
  /** 本文で図の下に付けたキャプション */
  caption: string | null;
  /** 図の実寸 */
  natural: Size;
  figure: ZoomFigure;
}

/**
 * 本文の図を拡大して見るダイアログ。画面いっぱいに図を出し、「拡大」「縮小」「全体を表示」で倍率を選ぶ（ピンチの動作に頼らない）。
 * 開いたときは全体表示。図の枠は矢印のキーとタッチで縦横に送れ、倍率を変えても枠の真ん中に見えていた所を保つ。
 * 代替文（題と画像の alt）とキャプションを本文と同じに出す。画像は開くたびにいま読めるかを確かめ、読めなくなっていれば出さない
 */
export function FigureZoom({
  target,
  open,
  onOpenChange,
  onClosed,
}: {
  target: ZoomTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 閉じ終えたとき。本文の図をもとの高さに見せる */
  onClosed: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(next) => !next && onClosed()}
    >
      {target && (
        <DialogContent size="screen" finalFocus={() => target.trigger}>
          <DialogTitle>
            <span className="block max-h-[12dvh] overflow-auto overscroll-contain [overflow-wrap:anywhere]">
              {target.title}
            </span>
          </DialogTitle>
          {/* 閉じると中身ごと消えるので、開くたびに倍率と送り位置は初めから */}
          <ZoomView target={target} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function ZoomView({ target }: { target: ZoomTarget }) {
  const t = useTranslations('Figure');
  const area = useRef<HTMLElement>(null);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [areaSize, setAreaSize] = useState<Size | null>(null);
  // 画像は開くたびに、いま読めるかを API に確かめてから出す（本文を開いたあとに読めなくなった添付を、ブラウザーが覚えた画像で見せない）
  const [image, setImage] = useState<'checking' | 'readable' | 'unavailable'>('checking');
  useEffect(() => {
    if (target.figure.kind !== 'image') return;
    const stop = new AbortController();
    fetch(target.figure.src, { method: 'HEAD', cache: 'no-store', signal: stop.signal }).then(
      (response) => setImage(response.ok ? 'readable' : 'unavailable'),
      () => {
        if (!stop.signal.aborted) setImage('unavailable');
      },
    );
    return () => stop.abort();
  }, [target.figure]);
  // 倍率を変える直前の送り位置と図の大きさ。描き直したあとに、真ん中に見えていた所を保つ
  const before = useRef<{ left: number; top: number; width: number; height: number } | null>(null);

  useLayoutEffect(() => {
    const el = area.current;
    if (el === null) return;
    // 余白（中の図の外側）を除いた、図を置ける大きさ
    const measure = () => setAreaSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fit = areaSize === null ? null : fitScale(target.natural, areaSize);
  const scale = fit === null ? null : scaleOf(zoom, fit);
  const shown =
    scale === null
      ? null
      : { width: target.natural.width * scale, height: target.natural.height * scale };

  useLayoutEffect(() => {
    const el = area.current;
    const was = before.current;
    if (el === null || was === null || shown === null) return;
    before.current = null;
    el.scrollLeft = keepCenter(
      { scroll: was.left, view: el.clientWidth, content: was.width },
      shown.width,
    );
    el.scrollTop = keepCenter(
      { scroll: was.top, view: el.clientHeight, content: was.height },
      shown.height,
    );
  });

  const choose = (next: Zoom | null) => {
    const el = area.current;
    if (next === null || el === null || shown === null) return;
    before.current = { left: el.scrollLeft, top: el.scrollTop, ...shown };
    setZoom(next);
  };
  // 図が出ていない間（画像を確かめている間と、読めない画像）は、倍率を変えられないようにして倍率も出さない
  const ready = fit !== null && (target.figure.kind === 'diagram' || image === 'readable');
  const larger = ready ? zoomIn(zoom, fit) : null;
  const smaller = ready ? zoomOut(zoom, fit) : null;

  return (
    <>
      <figure className="m-0 grid min-h-0 grid-rows-[minmax(0,1fr)_auto] gap-2">
        {/* 図を送る枠。フォーカスして矢印のキーで送れる。図が枠より小さければ真ん中に置く（大きければ余白は 0 になり、端まで送れる） */}
        <section
          ref={area}
          aria-label={t('enlarged')}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 送れる枠をキーで送るため
          tabIndex={0}
          className="grid overflow-auto overscroll-contain rounded-control bg-subtle-bg"
        >
          {shown !== null &&
            (target.figure.kind === 'image' ? (
              image === 'unavailable' ? (
                <p className={`${alert} m-auto`} role="alert">
                  {t('unavailable')}
                </p>
              ) : (
                image === 'readable' && (
                  // 大きさは倍率で決める（本文の画像の決まり max-width は受けない）
                  // biome-ignore lint/performance/noImgElement: 添付の URL をそのまま読む（読めるかは API が決める）
                  <img
                    src={target.figure.src}
                    alt={target.figure.alt}
                    width={target.natural.width}
                    height={target.natural.height}
                    onError={() => setImage('unavailable')}
                    className="m-auto block max-w-none"
                    style={shown}
                  />
                )
              )
            ) : (
              <div
                className="diagram-zoom m-auto [&>svg]:w-full"
                style={shown}
                // 本文の Mermaid の図。公開時に図の要素と属性だけを許して無害化した SVG を、そのまま写す
                // biome-ignore lint/security/noDangerouslySetInnerHtml: 無害化は API の公開時に済んでいる
                dangerouslySetInnerHTML={{ __html: target.figure.svg }}
              />
            ))}
        </section>
        {target.caption && (
          <figcaption
            className={`${hint} max-h-[12dvh] overflow-auto overscroll-contain text-center [overflow-wrap:anywhere]`}
          >
            {target.caption}
          </figcaption>
        )}
      </figure>
      <div className={`${actions} items-center`}>
        <Button size="small" disabled={smaller === null} onClick={() => choose(smaller)}>
          <ZoomOutIcon />
          {t('zoomOut')}
        </Button>
        <Button size="small" disabled={larger === null} onClick={() => choose(larger)}>
          <ZoomInIcon />
          {t('zoomIn')}
        </Button>
        <Button size="small" disabled={!ready || zoom === 'fit'} onClick={() => choose('fit')}>
          <MaximizeIcon />
          {t('fit')}
        </Button>
        <span role="status" className={`${hint} tabular-nums`}>
          {ready && scale !== null ? `${Math.round(scale * 100)}%` : ''}
        </span>
        <div className="ml-auto">
          <DialogClose>
            <XIcon />
            {t('close')}
          </DialogClose>
        </div>
      </div>
    </>
  );
}
