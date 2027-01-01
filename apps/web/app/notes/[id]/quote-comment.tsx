'use client';

import { COMMENT_QUOTE_LIMITS } from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  type ComponentProps,
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../../components/ui/button';
import { CommentIcon, PenIcon } from '../../../components/ui/icons';
import { browserApi } from '../../../lib/api';
import {
  type CommentQuote,
  findPassage,
  findQuote,
  passageIn,
  quoteContext,
  showQuote,
  unchangedPrefix,
} from '../../../lib/body-quote';
import { COMMENTS_ID } from '../../../lib/note-sections';
import {
  type SuggestedPassage,
  type SuggestionTarget,
  suggestedPassage,
} from '../../../lib/reader-suggestion';
import { revisionTextPath } from '../../../lib/section-link';
import { placeBesideSelection, visibleArea } from '../../../lib/selection-place';
import { textLink } from '../../styles';
import { type EditInput, SuggestEdit } from './suggest-edit';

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
 * 本文と同じ <main> の中に置く。revision はいま出している公開中の版の番号。
 * マウスで選んでいる間は出さず、離してから出す。キーボードでは Alt+F10（か Tab）でボタンに移り、Esc で消える（選択は残す）。
 * 本文の HTML にも選択にも手を加えず、文字を選ぶまで何も描かない。
 * 修正を提案できる人（suggestsTo に送り先のノートと、その人の ID を渡す）が、直せる文を選んだときは「修正を提案」も並べる（SuggestEdit）。
 * コメントを受け付けないノートでも置いておく。修正を書いている間に受け付けなくなって本文を読み直しても、書いたものを写せるように残す
 */
export function QuoteButton({
  revision,
  acceptsComments,
  suggestsTo,
}: {
  revision: number;
  acceptsComments: boolean;
  suggestsTo: SuggestionTarget | null;
}) {
  const t = useTranslations('QuoteButton');
  const tSuggest = useTranslations('SuggestEdit');
  const { setQuote } = useQuote();
  const layer = useRef<HTMLDivElement>(null);
  const [selected, setPassage] = useState<ReturnType<typeof passageIn>>(null);
  const passage = acceptsComments ? selected : null;
  const [suggesting, setSuggesting] = useState<{
    passage: SuggestedPassage;
    /** 書きかけの鍵（inputs） */
    place: string;
    to: SuggestionTarget;
    /** 閉じたときに読んでいた所へ戻る、選んだ文の段落 */
    block: HTMLElement | null;
  } | null>(null);
  /** 送っていない修正提案（鍵は placeOf）。同じ所の文を選び直せば続きを書ける。公開し直されてどこか分からなくなったもの（鍵は lostOf）は、同じ文を選べば続きを書ける */
  const [inputs, setInputs] = useState<
    ReadonlyMap<string, { passage: SuggestedPassage; input: EditInput }>
  >(new Map());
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

  const followBody = useEffectEvent(() => {
    const body = bodyBeside(layer.current);
    if (body === null) return;
    const move = (passage: SuggestedPassage) => {
      const found = findPassage(body, passage);
      const moved = found && suggestedPassage(found);
      return moved
        ? { passage: moved, place: placeOf(moved), block: blockOf(found) }
        : { passage, place: lostOf(passage) };
    };
    if (suggesting) setSuggesting({ ...suggesting, ...move(suggesting.passage) });
    setInputs(
      new Map(
        [...inputs.values()].map(({ passage, input }) => {
          const now = move(passage);
          return [now.place, { passage: now.passage, input }];
        }),
      ),
    );
  });
  // 公開し直された本文を読み直したら、書いている文と書きかけを、いまの本文の同じ文に付け替える。前後が変わっても、送り直すか選び直して続けられる
  // biome-ignore lint/correctness/useExhaustiveDependencies: 版が変わったときだけ動かす
  useLayoutEffect(() => followBody(), [revision]);

  const leaveSelection = () => {
    pressing.current = null;
    setPassage(null);
    document.getSelection()?.removeAllRanges();
  };
  const start = (quote: Omit<CommentQuote, 'revision'>) => {
    leaveSelection();
    // コメントの欄がまだ届いていないか、読み込めていなければ、見出しまで送る。届いていれば、欄が書く所まで送る（Comments）
    layer.current?.closest('main')?.querySelector(`[id="${COMMENTS_ID}"]`)?.scrollIntoView();
    setQuote({ ...quote, revision });
  };

  const suggestable = passage && suggestsTo !== null ? suggestedPassage(passage) : null;
  const suggest = (chosen: SuggestedPassage, to: SuggestionTarget) => {
    const block = blockOf(passage);
    const place = placeOf(chosen);
    const lost = inputs.get(lostOf(chosen));
    if (lost && !inputs.has(place)) {
      const rest = [...inputs].filter(([key]) => key !== lostOf(chosen));
      setInputs(new Map([...rest, [place, { ...lost, passage: chosen }]]));
    }
    leaveSelection();
    setSuggesting({ passage: chosen, place, to, block });
  };

  const tooLong = t('tooLong', { max: COMMENT_QUOTE_LIMITS.exact });
  return (
    <>
      <div ref={layer} className="absolute z-20 w-max print:hidden">
        <p role="status" className="sr-only">
          {passage &&
            (isQuotable(passage.quote)
              ? t(suggestable ? 'readyBoth' : 'ready', { shortcut: SHORTCUT })
              : tooLong)}
        </p>
        {passage &&
          (isQuotable(passage.quote) ? (
            <div className="flex gap-1">
              <FloatingButton
                title={t('hint', { shortcut: SHORTCUT })}
                aria-keyshortcuts={SHORTCUT}
                onClick={() => start(passage.quote)}
              >
                <CommentIcon />
                {t('comment')}
              </FloatingButton>
              {suggestable && suggestsTo && (
                <FloatingButton
                  title={tSuggest('hint')}
                  onClick={() => suggest(suggestable, suggestsTo)}
                >
                  <PenIcon />
                  {tSuggest('open')}
                </FloatingButton>
              )}
            </div>
          ) : (
            <p
              aria-hidden="true"
              className="m-0 rounded-control border border-border bg-bg px-3 py-1.5 text-meta text-muted shadow-md"
            >
              {tooLong}
            </p>
          ))}
      </div>
      {suggesting && (
        <SuggestEdit
          to={suggesting.to}
          revision={revision}
          passage={suggesting.passage}
          input={
            inputs.get(suggesting.place)?.input ?? {
              replacement: suggesting.passage.exact,
              reason: '',
            }
          }
          onInput={(input) =>
            setInputs((all) =>
              new Map(all).set(suggesting.place, { passage: suggesting.passage, input }),
            )
          }
          onSent={() =>
            setInputs((all) => {
              const rest = new Map(all);
              rest.delete(suggesting.place);
              return rest;
            })
          }
          onClose={() => setSuggesting(null)}
          finalFocus={() => {
            const { block } = suggesting;
            if (block?.isConnected) block.tabIndex = -1;
            return block;
          }}
        />
      )}
    </>
  );
}

/** 本文のどこの文か。同じ文がほかの所にもあれば、前後の文字で見分ける */
const placeOf = ({ exact, prefix, suffix }: SuggestedPassage) =>
  JSON.stringify([prefix, exact, suffix]);

/** どこにあるか分からなくなった文の、書きかけの鍵 */
const lostOf = ({ exact }: SuggestedPassage) => JSON.stringify([exact]);

/** 選んだ文のある段落 */
const blockOf = (passage: ReturnType<typeof passageIn>) =>
  passage?.ranges[0]?.startContainer.parentElement ?? null;

/** 選んだ文のそばに浮かべるボタン。押しても、本文の選択を外さない */
const FloatingButton = (props: Omit<ComponentProps<typeof Button>, 'className' | 'size'>) => (
  <Button
    size="small"
    className="shadow-md pointer-coarse:min-h-10"
    onMouseDown={(event) => event.preventDefault()}
    {...props}
  />
);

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

const displayedRevision = (body: Element) =>
  Number(body.closest('[data-note-revision]')?.getAttribute('data-note-revision'));

type Source = ReturnType<typeof quoteContext> & { appendedRevision?: number };
const Sources = createContext(new Map<string, Source>());
// 一覧を読み直すと同じ引用でもオブジェクトは作り直される。
const sourceKey = (noteId: string, quote: CommentQuote) => JSON.stringify([noteId, quote]);

/** 一覧と同じ人の権限で、同じ版は一度だけ読む。出典は表示中の一覧だけで共有する。 */
export function QuoteSources({
  noteId,
  comments,
  children,
}: {
  noteId: string;
  comments: readonly ({ deleted: true } | { deleted: false; quote: CommentQuote | null })[];
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(new Map<string, Source>());
  useLayoutEffect(() => {
    const groups = new Map<number, Map<string, CommentQuote>>();
    const keep = new Set<string>();
    for (const comment of comments) {
      if (comment.deleted || !comment.quote) continue;
      const { quote } = comment;
      const key = sourceKey(noteId, quote);
      const group = groups.get(quote.revision) ?? new Map<string, CommentQuote>();
      group.set(key, quote);
      groups.set(quote.revision, group);
      // 読めなくなった版は API が前後と位置を伏せる。確認できない間は前の見出しも出さない。
      if (quote.prefix || quote.suffix || quote.start !== undefined) keep.add(key);
    }
    setLoaded((previous) => new Map([...previous].filter(([key]) => keep.has(key))));
    const stop = new AbortController();
    const { signal } = stop;
    async function load() {
      // 版ごとに取り直し、返信と無関係な引用は応答が届くまで表示し続ける。
      for (const [number, group] of groups) {
        const fresh = new Map<string, Source>();
        try {
          const revision = await browserApi.revisions.get(
            { id: noteId, number, render: 'html' },
            { signal },
          );
          if (signal.aborted) return;
          const body = revision.html
            ? new DOMParser().parseFromString(revision.html, 'text/html').body
            : null;
          // 一覧には旧版の全文を残さず、照合できた画面の版だけを覚える。
          const current = bodyBeside(list.current);
          const shown = current ? displayedRevision(current) : 0;
          const prior =
            body &&
            current &&
            shown > number &&
            [...group.values()].some((quote) => quote.start !== undefined)
              ? unchangedPrefix(body, current)
              : null;
          for (const [key, quote] of group) {
            const context = body ? quoteContext(body, quote) : { section: '', headers: [] };
            const appendedRevision =
              prior && quote.start !== undefined && findQuote(prior, quote) !== null
                ? shown
                : undefined;
            fresh.set(key, { ...context, appendedRevision });
          }
        } catch {
          // 失敗した版だけ以前の表示も取り下げる。
          if (signal.aborted) return;
        }
        setLoaded((previous) => {
          const next = new Map(previous);
          for (const key of group.keys()) next.delete(key);
          for (const [key, source] of fresh) next.set(key, source);
          return next;
        });
      }
    }
    void load();
    return () => stop.abort();
  }, [comments, noteId]);
  return (
    <Sources value={loaded}>
      <div ref={list} className="contents">
        {children}
      </div>
    </Sources>
  );
}

/** 元の引用をセルごとに分けても、取り消した数字が復活しないようにする。 */
function QuotedRow({ quote, headers }: { quote: CommentQuote; headers: string[] }) {
  let start = 0;
  return quote.exact.split('\n').map((exact, index) => {
    const from = start;
    const end = from + exact.length;
    start = end + 1;
    const strikes = quote.strikes?.flatMap(([a, b]): [number, number][] =>
      a < end && b > from ? [[Math.max(a, from) - from, Math.min(b, end) - from]] : [],
    );
    return (
      <span key={from} className="block">
        {headers[index]} <QuotedText quote={{ ...quote, exact, strikes }} />
      </span>
    );
  });
}

/** 引用元の版の案内とは別に、引用した文を押したらいまの本文の同じ文へ移る。 */
export function CommentQuotation({ noteId, quote }: { noteId: string; quote: CommentQuote }) {
  const t = useTranslations('Comments');
  const source = use(Sources).get(sourceKey(noteId, quote));
  const [missing, setMissing] = useState(false);
  const show = (button: HTMLElement) => {
    const body = bodyBeside(button);
    const revision = body && displayedRevision(body);
    setMissing(
      !body ||
        !showQuote(body, quote, revision === quote.revision, revision === source?.appendedRevision),
    );
  };

  return (
    <>
      <blockquote className="mx-0 my-1.5 border-l-2 border-border-strong pl-3">
        <button
          type="button"
          title={t('goToQuote')}
          className="block cursor-pointer border-0 bg-transparent p-0 text-start text-meta text-muted hover:text-fg"
          onClick={(event) => show(event.currentTarget)}
        >
          <span className="sr-only">{t('goToQuote')}: </span>
          <span
            className={`wrap-anywhere whitespace-pre-wrap ${missing || source?.headers.length ? '' : 'line-clamp-3'}`}
          >
            {source?.headers.length ? (
              <QuotedRow quote={quote} headers={source.headers} />
            ) : (
              <QuotedText quote={quote} />
            )}
          </span>
        </button>
      </blockquote>
      <p role="status" className="m-0 flex flex-wrap gap-x-3 text-meta text-muted empty:hidden">
        {missing && <span>{t('quoteMissing')}</span>}
        {source?.section && <span className="wrap-anywhere">{source.section}</span>}
        {source && (
          <Link
            prefetch={false}
            href={revisionTextPath(noteId, quote.revision)}
            className={textLink}
          >
            {t('quoteSource', { revision: quote.revision })}
          </Link>
        )}
      </p>
    </>
  );
}
