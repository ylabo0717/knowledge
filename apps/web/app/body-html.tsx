'use client';

import { useLocale, useTranslations } from 'next-intl';
import {
  type ComponentPropsWithoutRef,
  type ComponentType,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { watchScrollAreas } from '../lib/body-scroll-areas';
import { ExternalVideo } from './external-video';
import { Slides } from './slides';
import { Video } from './video';

/** 枠の種類ごとの部品。本文を作り直したとき、reuse なら前の枠を残す */
const FRAME_KINDS: {
  selector: string;
  Part: ComponentType<{ frame: HTMLElement }>;
  reuse: boolean;
}[] = [
  { selector: '.slides', Part: Slides, reuse: true },
  { selector: '.video-embed', Part: Video, reuse: true },
  // iframe は場所を移すと読み込み直すので、残すと、書くたびに初めから再生し始める
  { selector: '.external-video', Part: ExternalVideo, reuse: false },
];

/** 本文の中でめくる資料と、再生する動画（添付と外部のサイト）の枠。key は React の部品を見分ける番号、source は初めの（部品を足す前の）HTML */
interface Frame {
  element: HTMLElement;
  key: number;
  source: string;
  Part: ComponentType<{ frame: HTMLElement }>;
}

/**
 * API が変換して無害化した本文の HTML を出し、めくる資料の枠（lib/file-cards.ts の slides）に操作とページの絵を足し、
 * 再生できない動画の枠（同じ所の video）をカードに替え、外部の動画の枠（lib/external-video.ts）を押したらプレーヤーにする。
 * 幅に収まらず横に送る表・コード・数式・図は、Tab で止まって矢印のキーで送れるようにし、続きのある側の端を薄くする。表は、項目名がそろった細い先頭列を左に固定する。
 * 読む画面の本文・下書き・コメント・プレビュー・公開の確認・管理者の画面で同じに使う。
 * プレビューは書くたびに HTML を作り直すので、同じ枠は前の要素を新しい場所へ移し、開いた PDF と見ていたページ、再生している動画を残す（残さない種類は FRAME_KINDS）
 */
export function BodyHtml({
  html,
  ref,
  ...props
}: Omit<ComponentPropsWithoutRef<'div'>, 'children' | 'dangerouslySetInnerHTML'> & {
  html: string;
  ref?: Ref<HTMLDivElement>;
}) {
  const t = useTranslations('BodyCards');
  const figure = useTranslations('Figure');
  const locale = useLocale();
  const scrollId = useId();
  const body = useRef<HTMLDivElement>(null);
  useImperativeHandle<HTMLDivElement | null, HTMLDivElement | null>(ref, () => body.current, []);
  const [frames, setFrames] = useState<Frame[]>([]);
  const latest = useRef(frames);
  const count = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: html は枠を探し直すきっかけで、副作用の中では DOM を読む
  useLayoutEffect(() => {
    const diagrams = body.current?.querySelectorAll('.mermaid:has(> svg)') ?? [];
    for (const [index, diagram] of diagrams.entries()) {
      for (const copy of diagram.querySelectorAll(':scope > .diagram-actions > .diagram-copy')) {
        copy.setAttribute(
          'aria-label',
          t('copyFigure', { number: index + 1, action: copy.textContent ?? '' }),
        );
      }
    }
    const before = latest.current;
    const selector = FRAME_KINDS.map((kind) => kind.selector).join();
    const elements = body.current?.querySelectorAll<HTMLElement>(selector) ?? [];
    const found = [...elements].flatMap((element): Frame[] => {
      // 画面を隠して戻したときは、HTML も枠もそのまま残っている
      const shown = before.find((frame) => frame.element === element);
      if (shown !== undefined) return [shown];
      const kind = FRAME_KINDS.find((one) => element.matches(one.selector));
      if (kind === undefined) return [];
      const source = element.outerHTML;
      const same = kind.reuse
        ? before.find((frame) => frame.source === source && !frame.element.isConnected)
        : undefined;
      if (same === undefined) return [{ element, key: count.current++, source, Part: kind.Part }];
      element.replaceWith(same.element);
      return [same];
    });
    if (found.length === 0 && before.length === 0) return;
    latest.current = found;
    setFrames(found);
  }, [html, t]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: html は付け直すきっかけで、副作用の中では DOM を読む
  useEffect(
    () => (body.current ? watchScrollAreas(body.current, figure, scrollId) : undefined),
    [html, figure, scrollId],
  );

  return (
    <>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: 無害化は API の変換で済んでいる。画面では変換も無害化もしない */}
      <div ref={body} {...props} dangerouslySetInnerHTML={{ __html: html }} />
      {/* 横に送れる表が、続きのある側の説明（aria-describedby）に使う。コメントの数だけ増えないよう、表のある本文にだけ置く */}
      {html.includes('<table') &&
        (['start', 'end', 'both'] as const).map((direction) => (
          <span hidden lang={locale} key={direction} id={`${scrollId}-${direction}`}>
            {figure('scrollTable', { direction })}
          </span>
        ))}
      {frames.map(({ element, key, Part }) => (
        <Part key={key} frame={element} />
      ))}
    </>
  );
}
