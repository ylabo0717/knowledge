'use client';

import { useTranslations } from 'next-intl';
import {
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../../../components/ui/dialog';
import { TocIcon, XIcon } from '../../../components/ui/icons';
import type { OpenBook } from '../../../lib/books';
import {
  followScroll,
  missingSection,
  readingLine,
  sectionSelection,
  sectionTarget,
  type TocItem,
} from '../../../lib/toc';
import { alert, tocLink } from '../../styles';
import { BookContents, BookLink } from './book-nav';
import { ReadingSettingsButton } from './reading-view';

/** 段ごとの字下げ */
const indents = ['', 'pl-3', 'pl-6'];

/** 本文の上の畳んだ目次を開かせるイベントの名前（openToc） */
const OPEN_TOC = 'knowledge:open-toc';

/** 本文の上の畳んだ目次（狭い画面）を開く。読みたい節を目次から選んでもらうときに使う */
export function openToc() {
  window.dispatchEvent(new Event(OPEN_TOC));
}

/** 項目を選んだとき。event はその項目のリンクを押したときのもの。リンクはそのまま見出しへ移り（ブラウザーが移す）、選んだ項目を覚えておく */
type OnSelect = (event: MouseEvent<HTMLAnchorElement>, anchor: string) => void;

/**
 * 本文の目次。項目を押すとその見出しへ移る。読み進めるのに合わせて、いま読んでいる見出しの項目を強める。
 * 広い画面（xl 以上）では本文の右に残し、狭い画面では本文の上に畳んで置き、その目次を読み過ぎたら、本文の途中から画面の右下の「目次」で開けるようにする。
 * いま読んでいる見出しはページで 1 度だけ決め（見えていない目次の分まで見出しの位置を測らない）、どの目次でも同じ項目を強める。
 * URL の節がページにないとき（MissingSection と組で使う）と、節へのリンクで移らずに選ばせるとき（openToc。SectionLinkLanding が呼ぶ）は、
 * 畳んだ目次を開いて選べるようにする。
 * 本から開いたとき（book）は、右の目次を本の目次にし、いま読んでいるノートの項目の下にこのノートの目次を入れる。
 * 狭い画面の本の目次は、題の上に別に置く（BookStrip）
 */
export function NoteToc({
  items,
  book,
  author,
  children,
}: {
  items: TocItem[];
  book: OpenBook | null;
  author?: ReactNode;
  children?: ReactNode;
}) {
  const [current, select] = useCurrentAnchor(items);
  return (
    <>
      {items.length > 0 && <InlineToc items={items} current={current} select={select} />}
      {children}
      {/* 広い画面では記事の右に書いた人と目次を並べ、目次だけを上に残す。狭い画面と HTML だけの記事では、書いた人を本文の下に置く */}
      <div className="contents xl:absolute xl:top-0 xl:left-full xl:ml-6 xl:block xl:h-full xl:w-56 xl:html-only:contents">
        {author}
        {(items.length > 0 || book !== null) && (
          <SideToc
            book={book}
            items={items}
            current={current}
            onSelect={(_, anchor) => select(anchor)}
          />
        )}
      </div>
    </>
  );
}

/** 狭い画面の目次。本文の上に畳んで置き、読み過ぎたら画面の右下の「目次」で開けるようにする */
function InlineToc({
  items,
  current,
  select,
}: {
  items: TocItem[];
  current: string | undefined;
  select: (anchor: string) => void;
}) {
  const t = useTranslations('Toc');
  const details = useRef<HTMLDetailsElement>(null);
  const passed = usePassed(details);
  const missing = useMissingSection();
  useEffect(() => {
    // 開くだけで、閉じるのは読む人に任せる
    if (missing !== null && details.current) details.current.open = true;
  }, [missing]);
  // 読みたい節を目次から選んでもらうとき（openToc）も開く
  useEffect(() => {
    const open = () => {
      if (details.current) details.current.open = true;
    };
    window.addEventListener(OPEN_TOC, open);
    return () => window.removeEventListener(OPEN_TOC, open);
  }, []);
  return (
    <>
      <details
        ref={details}
        className="my-4 rounded-control border border-border px-3 py-2 xl:hidden"
      >
        <summary className="cursor-pointer text-meta font-semibold text-muted">
          {t('title')}
        </summary>
        <nav aria-label={t('title')} className="mt-2 border-l border-border">
          <TocList items={items} current={current} onSelect={(_, anchor) => select(anchor)} />
        </nav>
      </details>
      {passed && <TocDialog items={items} current={current} select={select} />}
    </>
  );
}

function TocList({
  items,
  current,
  onSelect,
}: {
  items: TocItem[];
  current: string | undefined;
  onSelect: OnSelect;
}) {
  return (
    <ol className="m-0 grid list-none gap-0.5 p-0 text-meta">
      {items.map((item) => (
        <li key={item.anchor} className={indents[item.level]}>
          <a
            href={`#${item.anchor}`}
            aria-current={item.anchor === current ? 'location' : undefined}
            onClick={(event) => onSelect(event, item.anchor)}
            className={`${tocLink} block wrap-anywhere`}
          >
            {item.text}
          </a>
        </li>
      ))}
    </ol>
  );
}

/**
 * 広い画面の、本文の右に残る目次。目次が画面より長いときは目次だけを縦に送れ、読み進めると、いま読んでいる項目が見えるよう目次を送る。
 * 読む人が目次にポインターを載せている間（目次を自分で送って探している間）は送らない。
 * 目次の下に本文の表示の調整を置き、長い本文の途中からでも、読んでいる節を離れずに文字の大きさなどを変えられるようにする
 */
function SideToc({
  book,
  items,
  current,
  onSelect,
}: {
  book: OpenBook | null;
  items: TocItem[];
  current: string | undefined;
  onSelect: OnSelect;
}) {
  const t = useTranslations('Toc');
  const tBook = useTranslations('BookNav');
  const pane = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: いま読んでいる項目が変わるたびに、描いた印から測り直す
  useEffect(() => {
    const el = pane.current;
    // 狭い画面で隠れている間は測らない
    if (!el?.checkVisibility() || el.matches(':hover')) return;
    showCurrent(el);
  }, [current]);
  const list = <TocList items={items} current={current} onSelect={onSelect} />;
  return (
    <aside className="sticky top-20 mt-6 hidden max-h-[calc(100vh-7rem)] flex-col items-start gap-3 first:mt-0 xl:flex xl:html-only:hidden">
      <nav
        ref={pane}
        aria-label={book === null ? t('title') : tBook('contents')}
        className="min-h-0 self-stretch overflow-y-auto overscroll-contain"
      >
        {book === null ? (
          <>
            <p className="mt-0 mb-2 text-label font-semibold text-muted">{t('title')}</p>
            <div className="border-l border-border">{list}</div>
          </>
        ) : (
          <>
            <p className="mt-0 mb-2 text-meta">
              <BookLink book={book} />
            </p>
            <BookContents book={book}>
              {items.length > 0 && <div className="pl-5">{list}</div>}
            </BookContents>
          </>
        )}
      </nav>
      {/* 開いた面が本文に重なりすぎないよう、右（目次の側）へ開く */}
      <ReadingSettingsButton align="start" />
    </aside>
  );
}

/** 縦に送れる目次（pane）を、いま読んでいる項目が見える位置へ送る。見えていれば動かさない */
function showCurrent(pane: HTMLElement) {
  const item =
    pane.querySelector('[aria-current=location]') ?? pane.querySelector('[aria-current]');
  if (!item) return;
  const box = pane.getBoundingClientRect();
  const rect = item.getBoundingClientRect();
  const top = followScroll(
    { top: pane.scrollTop, height: pane.clientHeight },
    { top: rect.top - box.top + pane.scrollTop, height: rect.height },
  );
  if (top !== undefined) pane.scrollTop = top;
}

/**
 * 狭い画面で、本文の上の目次を読み過ぎたあとに画面の右下に出す「目次」と、押すと開く目次のダイアログ。
 * 開くと、いま読んでいる項目を見せてそこにフォーカスを置く。閉じるまでページは動かさない（ダイアログの間はページを送れず、
 * 項目を選んでもダイアログを閉じてから見出しへ移る）。Esc や「閉じる」ではフォーカスを「目次」に戻し、項目を選んだらその見出しに移す。
 * 文字を入力している間（コメントを書くときなど）は出さず、画面の下に浮かぶボタンで入力欄やキーボードの上を隠さない
 */
function TocDialog({
  items,
  current,
  select,
}: {
  items: TocItem[];
  current: string | undefined;
  select: (anchor: string) => void;
}) {
  const t = useTranslations('Toc');
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLElement>(null);
  // ダイアログで選んだ見出し。閉じ終えてから移る
  const chosen = useRef<HTMLElement>(null);
  const choose: OnSelect = (event, anchor) => {
    event.preventDefault();
    chosen.current = document.getElementById(anchor);
    // 見出しはふだんフォーカスを受けないので、移った先として受けられるようにする（Tab で止まる所は増やさない）
    chosen.current?.setAttribute('tabindex', '-1');
    setOpen(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) chosen.current = null;
        setOpen(next);
      }}
      onOpenChangeComplete={(next) => {
        const heading = chosen.current;
        if (next || !heading) return;
        select(heading.id);
        // 目次のリンクを押したのと同じく URL の節も変える（履歴に残り、URL の節がないという案内も消える）。同じ節ならそのまま見出しへ送る
        if (sectionTarget(location.hash, (id) => id === heading.id) === null) {
          location.hash = heading.id;
        }
        heading.scrollIntoView();
      }}
    >
      <div
        data-toc-button
        className="fixed right-4 bottom-4 z-10 mb-(--corner-height) rounded-control shadow-md typing:hidden max-sm:right-[8px] max-sm:[&>button]:size-[44px] max-sm:[&>button]:min-h-0 max-sm:[&>button]:p-0 xl:hidden"
      >
        <DialogTrigger>
          <TocIcon />
          <span className="max-sm:sr-only">{t('title')}</span>
        </DialogTrigger>
      </div>
      <DialogContent
        // いま読んでいる項目（最初の見出しより上を読んでいれば最初の項目）を見せて、そこから選び始める
        initialFocus={() => {
          const pane = list.current;
          if (!pane) return null;
          showCurrent(pane);
          return pane.querySelector<HTMLElement>('[aria-current]') ?? pane.querySelector('a');
        }}
        // 項目を選んだらその見出しへ。Esc や「閉じる」では「目次」へ戻す（null なら既定の戻り先）
        finalFocus={() => chosen.current}
      >
        <DialogTitle>{t('title')}</DialogTitle>
        <nav
          ref={list}
          aria-label={t('title')}
          className="overflow-y-auto overscroll-contain border-l border-border"
        >
          <TocList items={items} current={current} onSelect={choose} />
        </nav>
        <div>
          <DialogClose>
            <XIcon />
            {t('close')}
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * URL の節（共有されたリンクの `#見出し`、通知のメールのコメントの欄）が、いま出している最新の公開版にないときの案内。
 * 公開し直して見出しが変わると、前の版の URL の節には飛べないので、そのことと、目次から選べることを伝える。
 * 節があれば、本文が遅れて出ても、その節へ移る（app/section-arrival.tsx）
 */
export function MissingSection({ hasToc }: { hasToc: boolean }) {
  const t = useTranslations('Toc');
  const missing = useMissingSection();
  if (missing === null) return null;
  return (
    <p role="status" data-missing-section className={alert}>
      {t('missing', { missing, toc: hasToc ? 'yes' : 'no' })}
    </p>
  );
}

/**
 * URL の節がページになければ、その節の名前。読み込んだとき、URL の # が変わるたび、ページに要素が足されるたびに確かめる。
 * 本文の下の欄（コメント・このノートへのリンク）は本文より後に届くので、その中を指す節（コメントの見出しなど）は届いてから見つかる
 */
function useMissingSection(): string | null {
  const [missing, setMissing] = useState<string | null>(null);
  useEffect(() => {
    const update = () =>
      setMissing(missingSection(location.hash, (id) => document.getElementById(id) !== null));
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('hashchange', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('hashchange', update);
    };
  }, []);
  return missing;
}

/**
 * 本文の上の目次（el）を読み過ぎて、画面の上に外れたか。短いメモのように、ページを送っても本文の上の目次が見えたままなら false のまま
 */
function usePassed(el: RefObject<HTMLElement | null>): boolean {
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    if (!el.current) return;
    const observer = new IntersectionObserver(([entry]) =>
      setPassed(
        entry !== undefined && !entry.isIntersecting && entry.boundingClientRect.bottom <= 0,
      ),
    );
    observer.observe(el.current);
    return () => observer.disconnect();
  }, [el]);
  return passed;
}

/** 読む人が選んだ見出し。ページで 1 つだけ持ち、目次で強める項目と読み位置の記録（ReadingResume）が同じものを使う */
const selection = sectionSelection<Element>();

/**
 * 読む人が選んだ見出し（目次の項目、URL の節、節へのリンク・続きからで移った先）を覚える。null なら選んでいないことにする。
 * 選んだ見出しは、画面に見えている間はいま読んでいる見出しにする（sectionSelection）
 */
export function selectHeading(anchor: string | null): void {
  selection.select((anchor === null ? null : document.getElementById(anchor)) ?? undefined);
}

/**
 * いま画面で読んでいる見出しのアンカーを、ページの見出しの位置を測って決める。選んだ見出し（selectHeading）も使う。
 * anchors は本文の順に並んだ見出しのアンカー
 */
export function measureCurrentAnchor(anchors: readonly string[]): string | undefined {
  const tops = anchors.flatMap((anchor) => {
    const heading = document.getElementById(anchor);
    return heading ? [{ anchor, heading, top: heading.getBoundingClientRect().top }] : [];
  });
  // 上に残るヘッダー（狭い画面では残らず、読み進めると画面の上に外れる）の下から
  const top = Math.max(
    0,
    document.querySelector('body > header')?.getBoundingClientRect().bottom ?? 0,
  );
  const bottom = window.innerHeight;
  return selection.current(tops, { line: readingLine(top, bottom), bottom });
}

/**
 * スクロールに合わせて、いま読んでいる見出しのアンカーと、項目を選んだことを知らせる関数を返す。
 * 選んだ見出し（目次の項目、URL の節）は、画面に見えている間はいま読んでいる見出しにする（measureCurrentAnchor）
 */
function useCurrentAnchor(items: TocItem[]): [string | undefined, (anchor: string) => void] {
  const [current, setCurrent] = useState<string>();
  const update = useRef(() => {});
  useEffect(() => {
    if (items.length === 0) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setCurrent(measureCurrentAnchor(items.map(({ anchor }) => anchor)));
      });
    };
    const target = () => sectionTarget(location.hash, (id) => document.getElementById(id) !== null);
    const fromUrl = () => {
      selectHeading(target());
      measure();
    };
    update.current = measure;
    // 開いたときは、URL の節があるときだけ選ぶ（節へのリンクや続きからで先に移っていれば、その選択を残す）
    const initial = target();
    if (initial !== null) selectHeading(initial);
    measure();
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    window.addEventListener('hashchange', fromUrl);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      window.removeEventListener('hashchange', fromUrl);
    };
  }, [items]);
  const select = (anchor: string) => {
    selectHeading(anchor);
    // 見出しへ移ったあと（リンクで移るのは押した直後）に測る
    update.current();
  };
  return [current, select];
}
