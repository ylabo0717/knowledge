'use client';

import { COMMENT_QUOTE_LIMITS } from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../../components/ui/button';
import { CommentIcon } from '../../../components/ui/icons';
import { browserApi } from '../../../lib/api';
import { type CommentQuote, passageIn, showQuote } from '../../../lib/body-quote';
import { COMMENTS_ID } from '../../../lib/note-sections';
import { revisionTextPath } from '../../../lib/section-link';
import { placeBesideSelection, visibleArea } from '../../../lib/selection-place';
import { textLink } from '../../styles';

const QuoteContext = createContext<{
  quote: CommentQuote | null;
  setQuote: Dispatch<SetStateAction<CommentQuote | null>>;
}>({ quote: null, setQuote: () => {} });

/** 読む画面で、本文から選んでこれから書くコメントに付ける文を、本文の「コメント」（QuoteButton）からコメントの欄（Comments）へ渡す */
export function QuoteScope({ children }: { children: ReactNode }) {
  const [quote, setQuote] = useState<CommentQuote | null>(null);
  const value = useMemo(() => ({ quote, setQuote }), [quote]);
  return <QuoteContext value={value}>{children}</QuoteContext>;
}

/** これから書くコメントに付ける、本文から選んだ文 */
export const useQuote = () => use(QuoteContext);

/**
 * element と同じページの本文。画面のルーターは、前に開いたノートのページも隠して残すので、ページ全体からは探さない。
 * コメントの本文（同じ .note-body）には data-heading-links がない
 */
const bodyBeside = (element: Element | null) =>
  element?.closest('main')?.querySelector('.note-body[data-heading-links]') ?? null;

/** ボタンへ移るキー。書く画面の書式のツールバーと同じ */
const SHORTCUT = 'Alt+F10';

/**
 * 本文の文を選ぶと、そばに出る「コメント」。押すと、選んだ文をこれから書くコメントに付け、コメントの欄へ移る。
 * コメントを受け付けるノートの、本文と同じ <main> の中に置く。revision はいま出している公開中の版の番号。
 * マウスで選んでいる間は出さず、離してから出す。キーボードでは Alt+F10（か Tab）でボタンに移り、Esc で消える（選択は残す）。
 * 本文の HTML にも選択にも手を加えず、文字を選ぶまで何も描かない
 */
export function QuoteButton({ revision }: { revision: number }) {
  const t = useTranslations('QuoteButton');
  const { setQuote } = useQuote();
  const layer = useRef<HTMLDivElement>(null);
  const [passage, setPassage] = useState<ReturnType<typeof passageIn>>(null);
  // 押している所。マウスで本文を選んでいる間はボタンを出さず、ボタンを押している間は選択が解けても消さない（iPhone の Safari は、ボタンに触れると選択を解く）
  const pressing = useRef<'page' | 'button' | null>(null);

  useEffect(() => {
    const update = () => {
      // ボタンにフォーカスがある間も消さない（フォーカスを移すと選択を解くブラウザーでも、Enter で押せるように）
      if (pressing.current !== null || layer.current?.contains(document.activeElement)) return;
      const body = bodyBeside(layer.current);
      const selection = document.getSelection();
      setPassage(
        body && selection && !selection.isCollapsed
          ? passageIn(body, selection.getRangeAt(0))
          : null,
      );
    };
    const onLayer = (event: Event) =>
      event.target instanceof Node && layer.current?.contains(event.target) === true;
    const onPointerDown = (event: PointerEvent) => {
      if (onLayer(event)) pressing.current = 'button';
      else if (event.pointerType === 'mouse' && event.button === 0) {
        pressing.current = 'page';
        setPassage(null);
      } else pressing.current = null;
    };
    const onPointerUp = (event: PointerEvent) => {
      // ボタンの上で離したら、続くクリックで引用にするまで消さない
      if (pressing.current === null || onLayer(event)) return;
      pressing.current = null;
      update();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPassage(null);
      if (event.key !== 'F10' || !event.altKey) return;
      const button = layer.current?.querySelector('button');
      if (!button) return;
      event.preventDefault();
      button.focus();
    };
    const stop = new AbortController();
    const { signal } = stop;
    document.addEventListener('selectionchange', update, { signal });
    document.addEventListener('pointerdown', onPointerDown, { signal });
    document.addEventListener('pointerup', onPointerUp, { signal });
    document.addEventListener('pointercancel', onPointerUp, { signal });
    document.addEventListener('keydown', onKeyDown, { signal });
    window.addEventListener('resize', update, { signal });
    return () => stop.abort();
  }, []);

  useLayoutEffect(() => {
    const element = layer.current;
    const first = passage?.ranges[0]?.getClientRects()[0];
    const last = [...(passage?.ranges.at(-1)?.getClientRects() ?? [])].at(-1);
    if (element === null || !first || !last) return;
    const place = placeBesideSelection(
      { top: first.top, left: first.left, bottom: last.bottom },
      element.getBoundingClientRect(),
      visibleArea(),
      window.matchMedia('(pointer: coarse)').matches,
    );
    // スクロールしても選んだ文のそばに残るよう、ページの中の位置で置く
    const origin = element.offsetParent?.getBoundingClientRect() ?? { top: 0, left: 0 };
    element.style.top = `${place.top - origin.top}px`;
    element.style.left = `${place.left - origin.left}px`;
  }, [passage]);

  const start = (quote: Omit<CommentQuote, 'revision'>) => {
    pressing.current = null;
    setPassage(null);
    document.getSelection()?.removeAllRanges();
    // コメントの欄がまだ届いていないか、読み込めていなければ、見出しまで送る。届いていれば、欄が書く所まで送る（Comments）
    layer.current?.closest('main')?.querySelector(`[id="${COMMENTS_ID}"]`)?.scrollIntoView();
    setQuote({ ...quote, revision });
  };

  const tooLong = t('tooLong', { max: COMMENT_QUOTE_LIMITS.exact });
  return (
    <div ref={layer} className="absolute z-20 w-max print:hidden">
      <p role="status" className="sr-only">
        {passage && (isQuotable(passage.quote) ? t('ready', { shortcut: SHORTCUT }) : tooLong)}
      </p>
      {passage &&
        (isQuotable(passage.quote) ? (
          <Button
            size="small"
            className="shadow-md pointer-coarse:min-h-10"
            title={t('hint', { shortcut: SHORTCUT })}
            aria-keyshortcuts={SHORTCUT}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => start(passage.quote)}
          >
            <CommentIcon />
            {t('comment')}
          </Button>
        ) : (
          <p
            aria-hidden="true"
            className="m-0 rounded-control border border-border bg-bg px-3 py-1.5 text-meta text-muted shadow-md"
          >
            {tooLong}
          </p>
        ))}
    </div>
  );
}

const isQuotable = ({ exact }: Pick<CommentQuote, 'exact'>) =>
  exact.length <= COMMENT_QUOTE_LIMITS.exact;

export function QuotedText({ quote }: { quote: CommentQuote }) {
  const { exact, strikes } = quote;
  if (!strikes) return exact;
  const text: ReactNode[] = [];
  let previous = 0;
  for (const [from, to] of strikes) {
    text.push(exact.slice(previous, from), <del key={from}>{exact.slice(from, to)}</del>);
    previous = to;
  }
  return (
    <>
      {text}
      {exact.slice(previous)}
    </>
  );
}

/**
 * コメントが引用した本文の文。押すと、いまの本文の同じ文へ移って少しの間だけ塗る。
 * いまの本文で位置を特定できなければ、そのことと、選んだときの版の全文へのリンク（読む人がその版を読めるときだけ）を出す
 */
export function CommentQuotation({ noteId, quote }: { noteId: string; quote: CommentQuote }) {
  const t = useTranslations('Comments');
  const [missing, setMissing] = useState(false);
  const [readable, setReadable] = useState(false);

  const show = async (button: HTMLElement) => {
    const body = bodyBeside(button);
    const revision = body?.closest('[data-note-revision]')?.getAttribute('data-note-revision');
    if (body && showQuote(body, quote, revision === String(quote.revision))) {
      setMissing(false);
      return;
    }
    setMissing(true);
    try {
      const { revisions } = await browserApi.revisions.list({ id: noteId });
      setReadable(revisions.some(({ number }) => number === quote.revision));
    } catch {
      // 読めるかが分からなければ、開けないかもしれないリンクは出さない
    }
  };

  return (
    <>
      <blockquote className="mx-0 my-1.5 border-l-2 border-border-strong pl-3">
        <button
          type="button"
          title={t('goToQuote')}
          className="block cursor-pointer border-0 bg-transparent p-0 text-start text-meta text-muted hover:text-fg"
          onClick={(event) => void show(event.currentTarget)}
        >
          <span className="sr-only">{t('goToQuote')}: </span>
          <span className={`wrap-anywhere whitespace-pre-wrap ${missing ? '' : 'line-clamp-3'}`}>
            <QuotedText quote={quote} />
          </span>
        </button>
      </blockquote>
      <p role="status" className="m-0 flex flex-wrap gap-x-3 text-meta text-muted empty:hidden">
        {missing && <span>{t('quoteMissing')}</span>}
        {missing && readable && (
          <Link href={revisionTextPath(noteId, quote.revision)} className={textLink}>
            {t('quoteSource', { revision: quote.revision })}
          </Link>
        )}
      </p>
    </>
  );
}
