'use client';

import { EditorView } from 'codemirror';
import { useTranslations } from 'next-intl';
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Button, buttonClass } from '../../components/ui/button';
import {
  ColumnsIcon,
  EyeIcon,
  PenIcon,
  SyncIcon,
  TocIcon,
  ZapIcon,
} from '../../components/ui/icons';
import { Menu, MenuActionItem, MenuContent, MenuNote, MenuTrigger } from '../../components/ui/menu';
import { Tabs, TabsList, TabsTab } from '../../components/ui/tabs';
import { Toggle } from '../../components/ui/toggle';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { type BodyLayout, readBodyLayout, saveBodyLayout } from '../../lib/body-layout';
import {
  diagramKey,
  imageKey,
  offsetOf,
  pairBlocks,
  positionAt,
  type SourceHeading,
  type SyncBlock,
  sourceBlocks,
  sourceHeadings,
  syncMarks,
} from '../../lib/body-sync';
import { bodyLang } from '../../lib/body-words';
import { hasNumberedFiles } from '../../lib/file-cards';
import { type PreviewView, previewUpdates } from '../../lib/preview-updates';
import { treeUpTo } from '../../lib/syntax-tree';
import { useBodyWords } from '../../lib/use-body-words';
import { BodyHtml } from '../body-html';
import { FailureMessage } from '../failure-message';
import { alert } from '../styles';
import { localStore } from './edit-position';
import { renderPreview, type Shown } from './render-preview';
import { UnavailableFiles } from './unavailable-files';

/** 入力が止まってからプレビューを作り直すまで。打つたびに公開と同じ変換のスレッドを使わないよう、少し待つ */
const PREVIEW_DELAY_MS = 400;

/** 横に並べられる画面の幅。本文とプレビューのどちらも、読む画面の本文に近い幅を取れるとき */
const WIDE = '(min-width: 1200px)';

const subscribeWide = (onChange: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};

/** 横に並べられる幅か。サーバーでの描画では狭い扱い（タブ）にする */
const useWide = () =>
  useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );

/** プレビューの見出し。公開の変換が節にする最上位の見出しだけ（原稿の sourceHeadings と同じ並び） */
const PREVIEW_HEADINGS = ':scope > :is(h1, h2, h3, h4, h5, h6)';

/** プレビューの描けなかった Mermaid の図。コードのまま出る */
const PREVIEW_BROKEN_DIAGRAM = 'div.code-block:has(> pre > code.language-mermaid)';
const PREVIEW_IMAGE = 'img, .unavailable-image, .external-image';

/** 段落（キャプション付きは figure）の初めの画像（読めない添付は代わりの印、外部の画像はリンク）。前の空白の文字は飛ばす */
function leadingImage(block: Element): Element | null {
  if (block.tagName !== 'P' && block.tagName !== 'FIGURE') return null;
  for (const child of block.childNodes) {
    if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim() === '') continue;
    return child instanceof Element && child.matches(PREVIEW_IMAGE) ? child : null;
  }
  return null;
}

/** 高くなるもの（図・段落の初めの画像・画像の書き方で本文の中に表示したファイル）と、原稿のものと見分ける値 */
function tallPart(block: Element): { element: Element; key: string } | null {
  if (block.matches('div.mermaid')) {
    return { element: block, key: diagramKey(block.getAttribute('data-source') ?? '') };
  }
  if (block.matches(PREVIEW_BROKEN_DIAGRAM)) {
    return { element: block, key: diagramKey(block.querySelector('code')?.textContent ?? '') };
  }
  const image = block.matches('.file-embed[data-src]') ? block : leadingImage(block);
  // 本文の中に表示したファイル・読めない添付の印・外部の画像のリンクは、本文に書いた行き先を data-src に持つ
  const src = image?.getAttribute('src') ?? image?.getAttribute('data-src');
  return image ? { element: image, key: imageKey(src ?? '') } : null;
}

/** プレビューの本文の直下の要素を、位置の対応に使う種類に分ける（原稿の sourceBlocks と同じ並び） */
function previewBlock(block: Element, top: number): SyncBlock<number> {
  const at = (element: Element) => element.getBoundingClientRect().top - top;
  if (/^H[1-6]$/.test(block.tagName)) return { kind: 'heading', top: at(block) };
  const tall = tallPart(block);
  if (tall === null) return { kind: 'other', top: at(block) };
  return {
    kind: 'tall',
    key: tall.key,
    top: at(tall.element),
    bottom: tall.element.getBoundingClientRect().bottom - top,
  };
}

/**
 * 本文の中の位置を対応づけるための測り。top は本文の上端の画面（ウィンドウ）での位置、
 * blocks は本文の最上位の要素（位置は本文の上端から）、end は本文の高さ
 */
interface Geometry {
  top: number;
  blocks: SyncBlock<number>[];
  end: number;
}

function editorGeometry(view: EditorView): Geometry {
  return {
    top: view.documentTop,
    blocks: sourceBlocks(view.state, (at, edge) => view.lineBlockAt(at)[edge]),
    end: view.contentHeight,
  };
}

function previewGeometry(content: HTMLElement): Geometry {
  const { top, height } = content.getBoundingClientRect();
  return {
    top,
    blocks: [...content.children].map((block) => previewBlock(block, top)),
    end: height,
  };
}

/** from の本文の上端から offset の位置に対応する、to の本文の上端からの位置 */
function mapOffset(from: Geometry, to: Geometry, offset: number): number {
  const [fromBlocks, toBlocks] = pairBlocks(from.blocks, to.blocks);
  return offsetOf(syncMarks(toBlocks), to.end, positionAt(syncMarks(fromBlocks), from.end, offset));
}

export interface NoteBodyHandle {
  /** エディターを見せる（プレビューのタブを開いていれば「書く」に切り替える） */
  showEditor(): void;
}

/** 上に残る行の、残っているときの下端 */
const barBottom = (bar: HTMLElement) =>
  Number.parseFloat(getComputedStyle(bar).top) + bar.offsetHeight;

/** area の中のエディター */
const viewIn = (area: RefObject<HTMLElement | null>) =>
  area.current ? EditorView.findFromDOM(area.current) : null;

/** 見出しの一覧での字下げ（いちばん浅い見出しからの段） */
const indents = ['', 'pl-5', 'pl-8', 'pl-11', 'pl-14', 'pl-17'];

/** プレビューを手で送ったとみなすキー */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/**
 * 書く画面の本文の欄。「書く｜プレビュー」のタブで切り替え、広い画面では「横に並べる」で本文とプレビューを並べる
 * （並べ方は端末ごとに残す。lib/body-layout.ts）。「見出し」から原稿の見出しを選ぶと、見えている本文とプレビューをその節へ送る。
 * タブを切り替えても、見出しと画像・図で区切った節の同じ割合の位置を見せる（lib/body-sync.ts）。
 * 並べている間は、プレビューを本文の見ている位置に追従させ、プレビューを手で送ったら追従を止める。
 * プレビューは見えている間だけ作り直し、1 本ずつ送る（lib/preview-updates.ts）。
 * 並べ方を変えても、エディター（children）は作り直さず隠すか並べるかだけにして、本文・カーソル・元に戻すの履歴を保つ
 */
export function NoteBody({
  ref,
  label,
  previewIdPrefix,
  publicLinks,
  sourceId,
  userId,
  markdown,
  editorArea,
  uploading,
  sideBySide = true,
  headingMenu = true,
  editorTools,
  publish,
  status,
  children,
}: {
  ref?: Ref<NoteBodyHandle>;
  /** 欄の名前。タブとプレビューの読み上げの名前に使う。渡さなければノートの本文 */
  label?: string;
  /** プレビューの HTML の id の前に付ける文字。ほかの本文と同じページに出す欄（コメント）で、id を重ねないために渡す */
  previewIdPrefix?: string;
  /** 全員が読む本文（「このサイトについて」）か。プレビューの内部リンクも、だれでも読めるノートだけに張る */
  publicLinks?: boolean;
  sourceId?: string;
  userId: string;
  /** いまの原稿の本文 */
  markdown: string;
  /** children のエディターを包む要素。エディター（CodeMirror）を探して、見出しと位置を読む */
  editorArea: RefObject<HTMLElement | null>;
  /** 送っている最中の添付の数。送り終えるまで、タブのプレビューは開かせない */
  uploading: number;
  /**
   * 広い画面で「横に並べる」を使えるか。読む画面のコメント欄のように記事の幅（760px）の中にある欄では、
   * 2 列にすると各列が狭すぎるので false にし、端末に残った並べ方にかかわらずタブだけにする
   */
  sideBySide?: boolean;
  /** 見出しへ移るメニューを出すか。数行しか書かないコメントでは出さない */
  headingMenu?: boolean;
  /** 「見出し」の隣に置く、エディターの操作（検索）。エディターが見えている間だけ出す */
  editorTools?: ReactNode;
  /**
   * 右端に置く、公開の確認を開くボタン（PublishControl）。長い本文のどこを書いていても、送らずに押せるようにする。
   * 渡すと、行を 1 段に収めるため、ほかの操作の名前を読み上げとツールチップだけにする
   */
  publish?: ReactNode;
  /** 保存の状態。本文を書き進めても上に残る行に出す */
  status?: ReactNode;
  children: ReactNode;
}) {
  const words = useBodyWords();
  const t = useTranslations('BodyEditor');
  const errorMessage = useApiErrorMessage();
  const canSide = useWide() && sideBySide;
  const [preferred, setPreferred] = useState<BodyLayout>('tabs');
  useEffect(() => {
    const storage = localStore();
    if (storage) setPreferred(readBodyLayout(storage, userId));
  }, [userId]);
  const side = canSide && preferred === 'side';
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  useImperativeHandle(ref, () => ({ showEditor: () => setTab('write') }), []);
  const writeShown = side || tab === 'write';
  const previewShown = side || tab === 'preview';

  const [preview, setPreview] = useState<PreviewView<Shown>>({
    shown: null,
    status: 'idle',
    message: null,
    auto: true,
    outdated: false,
  });
  const [updates] = useState(() =>
    previewUpdates(
      (markdown) =>
        renderPreview(markdown, words, t, errorMessage, {
          idPrefix: previewIdPrefix,
          publicLinks,
          sourceId,
        }),
      setPreview,
    ),
  );
  const latestMarkdown = useRef(markdown);
  useEffect(() => {
    if (!previewShown) return;
    updates.edited(latestMarkdown.current);
    updates.open();
    return () => updates.close();
  }, [previewShown, updates]);
  useEffect(() => {
    latestMarkdown.current = markdown;
    if (!previewShown) return;
    const timer = setTimeout(() => updates.edited(markdown), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [markdown, previewShown, updates]);

  const editorView = () => viewIn(editorArea);
  // タブ・見出し・並べ方の行。本文を読み進めても上に残り、残ったときの下端を読んでいる位置の線とする
  // （本文の上端がこの線より下にあれば、まだ題やタグを見ている）
  const toolbar = useRef<HTMLDivElement>(null);
  const readingLine = () => {
    const bar = toolbar.current;
    if (bar === null) return 0;
    // 本文の検索の欄（find-replace.tsx）が開いていれば、この行の下に残る
    const find = editorView()?.dom.querySelector<HTMLElement>('.cm-panels-top')?.offsetHeight ?? 0;
    return barBottom(bar) + find;
  };
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = toolbar.current;
    if (bar === null) return;
    // 行の高さは、画面の幅・文字の大きさ・公開できないわけで変わる。下についてくるもの（検索の欄・右の丸いボタン・プレビューの欄）が隠れないよう、下端を渡す
    const observer = new ResizeObserver(() => {
      root.current?.style.setProperty('--body-bar-bottom', `${barBottom(bar)}px`);
    });
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  const previewContent = useRef<HTMLDivElement>(null);
  const previewPane = useRef<HTMLElement>(null);

  // タブを切り替えるとき、前のタブで読んでいた位置。切り替えたあとのタブの同じ位置を、同じ高さに見せる
  const carried = useRef<{ from: Geometry; offset: number } | null>(null);
  function geometryOf(pane: 'write' | 'preview'): Geometry | null {
    if (pane === 'write') {
      const view = editorView();
      return view ? editorGeometry(view) : null;
    }
    return previewContent.current ? previewGeometry(previewContent.current) : null;
  }
  function switchTab(next: 'write' | 'preview') {
    if (next === tab) return;
    const from = geometryOf(tab);
    const line = readingLine();
    // 本文の上端がまだ見えている（題やタグを見ている）ときは、ページを送らない
    carried.current = from !== null && from.top < line ? { from, offset: line - from.top } : null;
    setTab(next);
  }
  useLayoutEffect(() => {
    const position = carried.current;
    if (position === null || side) return;
    const to = geometryOf(tab);
    // プレビューをまだ作っていなければ、できたときに合わせる
    if (to === null) return;
    carried.current = null;
    // 切り替えた直後はページが縮んで上に戻っていることがあるので、ページの中の位置で送る
    window.scrollTo(
      0,
      window.scrollY + to.top + mapOffset(position.from, to, position.offset) - readingLine(),
    );
  });

  // 並べている間の追従。プレビューを手で送ったら止める
  const [paused, setPaused] = useState(false);
  const follow = useEffectEvent(() => {
    const view = editorView();
    const pane = previewPane.current;
    const content = previewContent.current;
    if (!side || paused || !view || !pane || !content) return;
    const from = editorGeometry(view);
    // プレビューの中身が送らないときに始まる高さ（欄の上端から線と余白のぶん下）。本文の欄も同じだけ下から始まる
    const line =
      pane.getBoundingClientRect().top +
      pane.clientTop +
      Number.parseFloat(getComputedStyle(pane).paddingTop);
    const to = previewGeometry(content);
    const target = mapOffset(from, to, line - from.top);
    // 本文のうちその高さにある位置を、プレビューの同じ高さに合わせる。どちらも送っていなければ 1 行目どうしがそろう
    pane.scrollTop += to.top + target - line;
  });
  const hasPreview = preview.shown !== null;
  useEffect(() => {
    // プレビューができると中身の要素ができるので、そこから見張る
    if (!side || paused || !hasPreview) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(follow);
    };
    // 本文を送る・書いて本文の高さが変わる・プレビューの画像や図が読み込まれて高さが変わるたびに合わせ直す
    const observer = new ResizeObserver(schedule);
    const view = viewIn(editorArea);
    if (view) observer.observe(view.contentDOM);
    if (previewContent.current) observer.observe(previewContent.current);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [side, paused, hasPreview, editorArea]);

  function chooseLayout(next: BodyLayout) {
    setPreferred(next);
    setPaused(false);
    const storage = localStore();
    if (storage) saveBodyLayout(storage, userId, next);
  }

  // 「見出し」を開いたときの原稿の見出し。選んだらエディターに戻すか（エディターが見えているとき）
  const [headings, setHeadings] = useState<SourceHeading[]>([]);
  const focusEditor = useRef(false);
  function loadHeadings() {
    focusEditor.current = false;
    const view = editorView();
    if (view === null) return;
    // 一覧には原稿の最後までの見出しを出す（開いた直後の構文木は、文書の初めの一部しか読んでいない）
    const tree = treeUpTo(view.state, view.state.doc.length);
    setHeadings(sourceHeadings(view.state, tree));
  }
  // 選んだ見出し。メニューが閉じきってから（開いている間はページを送れない）送る
  const chosen = useRef<{ index: number; heading: SourceHeading } | null>(null);
  function choose(index: number, heading: SourceHeading) {
    chosen.current = { index, heading };
    // エディターが見えていれば、閉じたあとにエディターに戻って続きを書けるようにする
    focusEditor.current = writeShown;
  }
  function jump() {
    const target = chosen.current;
    chosen.current = null;
    if (target === null) return;
    const { index, heading } = target;
    const line = readingLine();
    const view = editorView();
    if (writeShown && view) {
      view.dispatch({
        selection: { anchor: heading.from },
        effects: EditorView.scrollIntoView(heading.from, { y: 'start', yMargin: line + 8 }),
      });
      // 見ていなかった行の高さは見積もりなので、エディターが行を測ったあと（次の描画のあと）に見出しを読む位置の線に合わせ直す
      const align = () =>
        window.scrollBy(0, view.documentTop + view.lineBlockAt(heading.from).top - line - 8);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          align();
          requestAnimationFrame(align);
        }),
      );
    }
    if (side) {
      // 本文を送ったあとに追従で合わせる
      setPaused(false);
      return;
    }
    const shownHeading = previewContent.current?.querySelectorAll(PREVIEW_HEADINGS)[index];
    if (!writeShown && shownHeading) {
      window.scrollBy(0, shownHeading.getBoundingClientRect().top - line - 8);
    }
  }
  const listed = headings
    .map((heading, index) => ({ heading, index }))
    .filter(({ heading }) => heading.text !== '');
  const top = Math.min(...listed.map(({ heading }) => heading.level));

  // 狭いときは、行を 1 段に収めるため、タブと「見出し」の部品を減らす。公開のボタンもある行は、一覧の隣でも狭くなるので、
  // 画面ではなく行の幅で決め、タブもアイコンだけにする
  const compact = publish !== undefined;
  const tabIcon = headingMenu && !compact ? 'max-sm:hidden' : undefined;
  const tabName = compact ? '@max-2xl:sr-only' : undefined;
  const tabIconOnly = compact && 'narrow';
  const headingsName = compact ? '@max-2xl:sr-only' : 'max-sm:sr-only';
  const inRow = compact && !side;
  const updating = preview.status === 'updating';
  const outdated = !updating && preview.outdated && preview.status !== 'failed';
  const pauseByHand = () => {
    if (side) setPaused(true);
  };

  // わけは長く折り返すので、上に残る操作の行ではなく欄のそばに出す（操作の行の高さを変えない）
  const failure = preview.status === 'failed' && (
    <p
      role="alert"
      className={`${alert} text-danger text-meta ${side ? 'mt-2 mb-0' : 'mt-0 mb-3'}`}
    >
      {preview.message !== null && (
        <FailureMessage>
          {t('failure', {
            message: preview.message,
            previous: preview.shown === null ? 'no' : 'yes',
          })}
        </FailureMessage>
      )}
    </p>
  );

  return (
    <div ref={root} className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {/*
        広い画面ではヘッダー（高さは globals.css の --header-height）の下に、狭い画面ではヘッダーが残らないので画面の上端に残す。
        プレビューの操作もこの行に置き、プレビューの欄の上には置かない（並べている間は 2 列にしてプレビューの上に置く）。
        こうして本文とプレビューの欄を同じ高さから始める
      */}
      <div
        ref={toolbar}
        data-body-bar=""
        className={`sticky top-0 z-5 bg-bg py-1 sm:top-(--header-height) ${side ? 'grid grid-cols-2 gap-6' : `flex flex-wrap items-center gap-2 ${compact ? 'max-sm:gap-1 justify-end' : 'justify-between'}`} ${compact ? '@container' : ''}`}
      >
        <div
          className={`flex flex-wrap items-center gap-2 max-sm:gap-1 ${compact ? 'me-auto' : ''}`}
        >
          {!side && (
            <Tabs value={tab} onValueChange={(next) => next !== null && switchTab(next)}>
              <TabsList aria-label={t('view', { label: label ?? t('body') })}>
                <TabsTab value="write" iconOnly={tabIconOnly}>
                  <PenIcon className={tabIcon} />
                  <span className={tabName}>{t('write')}</span>
                </TabsTab>
                {/* 送っている最中の画像はまだ本文になく、失敗のわけも書くタブに出るので、送り終えるまで開かせない */}
                <TabsTab
                  value="preview"
                  iconOnly={tabIconOnly}
                  disabled={tab === 'write' && uploading > 0}
                >
                  <EyeIcon className={tabIcon} />
                  <span className={tabName}>{t('preview')}</span>
                </TabsTab>
              </TabsList>
            </Tabs>
          )}
          {headingMenu && (
            <Menu
              onOpenChange={(open) => open && loadHeadings()}
              onOpenChangeComplete={(open) => !open && jump()}
            >
              <MenuTrigger
                className={`${buttonClass('default', 'small')} ${compact ? '@max-2xl:pr-2.5' : 'max-sm:pr-2.5'}`}
              >
                <TocIcon />
                <span className={headingsName}>{t('headings')}</span>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 12 12"
                  className={`size-3 ${compact ? '@max-2xl:hidden' : 'max-sm:hidden'}`}
                >
                  <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="2" />
                </svg>
              </MenuTrigger>
              <MenuContent
                align="start"
                sideOffset={6}
                finalFocus={() =>
                  focusEditor.current ? (editorView()?.contentDOM ?? null) : undefined
                }
              >
                {listed.length === 0 && <MenuNote>{t('noHeadings')}</MenuNote>}
                {listed.map(({ heading, index }) => (
                  <MenuActionItem key={heading.from} onSelect={() => choose(index, heading)}>
                    <span
                      className={`flex items-baseline gap-2 ${indents[heading.level - top] ?? ''}`}
                    >
                      <span className="min-w-0 flex-1 truncate">{heading.text}</span>
                      <span className="shrink-0 text-meta text-muted">
                        {t('line', { line: heading.line })}
                      </span>
                    </span>
                  </MenuActionItem>
                ))}
              </MenuContent>
            </Menu>
          )}
          {writeShown && editorTools}
          {/* 狭い画面では並べられないので、選ぶボタンも出さない（選んであれば広げたときに並べる） */}
          {canSide && (
            <Toggle
              tone="accent"
              size="icon"
              title={t('sideBySide')}
              pressed={side}
              onPressedChange={(pressed) => chooseLayout(pressed ? 'side' : 'tabs')}
            >
              <ColumnsIcon />
              <span className="sr-only">{t('sideBySide')}</span>
            </Toggle>
          )}
          {status}
        </div>
        {/* 公開のボタンがあれば、中身を行に直に並べる。ボタンの下に出すわけを、行の幅いっぱいに置くため */}
        <div
          className={`text-meta text-muted ${inRow ? 'contents' : 'flex flex-wrap items-center justify-end gap-2 empty:hidden'}`}
        >
          {previewShown && (
            <>
              {/* 公開のボタンと同じ行に「更新中…」を出すと、消えるときに折り返しが変わり、ボタンが押している指の下から動く。読み上げだけにし、目には本文を薄くして伝える */}
              <p role="status" className={inRow && !outdated ? 'sr-only' : 'm-0'}>
                {updating && t('updating')}
                {outdated && t('outdated')}
              </p>
              {/* 欄を送っていてもわかるよう、失敗したことだけをここにも短く出す（わけは欄のそば。failure） */}
              {preview.status === 'failed' && (
                <p className="m-0 text-danger">{t('updateFailed')}</p>
              )}
              {(preview.status === 'failed' || !preview.auto) && (
                <Button size="small" disabled={updating} onClick={updates.refresh}>
                  {preview.status === 'failed' ? t('retry') : t('update')}
                </Button>
              )}
              {/* プレビューを手で送ると追従を止める。止めている間だけ出す */}
              {side && paused && (
                <Button size="small" onClick={() => setPaused(false)}>
                  <SyncIcon />
                  {t('sync')}
                </Button>
              )}
              <Toggle
                tone="accent"
                {...(compact && { size: 'icon' as const, title: t('auto') })}
                pressed={preview.auto}
                onPressedChange={updates.setAuto}
              >
                <ZapIcon />
                <span className={compact ? 'sr-only' : undefined}>{t('auto')}</span>
              </Toggle>
            </>
          )}
          {publish}
        </div>
      </div>
      {/* 並べ方を変えても要素の並びは変えず、エディターを作り直さない */}
      <div
        className={
          side
            ? 'note-body-side grid grid-cols-2 items-start gap-6'
            : 'grid grid-cols-[minmax(0,1fr)]'
        }
      >
        <div hidden={!writeShown} className="min-w-0">
          {children}
        </div>
        {/*
          並べている間は、欄と失敗のわけを合わせて画面に収まる高さにし、わけは欄の下に置いて欄を縮める。
          中身の前に置くと、追従が中身の 1 行目に合わせるので欄の上に送り出されて見えず、出たり消えたりするたびに中身がずれる。
          欄に重ねると、中身の最後の行とスクロールバーを隠す
        */}
        <div
          hidden={!previewShown}
          className={
            side
              ? 'sticky top-[calc(var(--body-bar-bottom)+--spacing(3))] flex max-h-[calc(100vh-var(--body-bar-bottom)-3rem)] min-w-0 flex-col'
              : 'min-w-0'
          }
        >
          {!side && failure}
          {/* 並べている間はプレビューだけを送れるよう、キーボードでも選べる領域にする。手で送ったかを、ホイール・指・キー・スクロールバーで見る */}
          <section
            ref={previewPane}
            aria-label={label === undefined ? t('preview') : t('previewOf', { label })}
            tabIndex={side ? 0 : undefined}
            // 並べている間は本文の欄（線 1px と余白）と同じだけ内側から始め、1 行目の高さをそろえる
            className={
              side ? 'min-h-0 overflow-y-auto border border-transparent px-4 py-3' : undefined
            }
            onWheel={pauseByHand}
            onTouchMove={pauseByHand}
            onKeyDown={(event: KeyboardEvent) => {
              // 資料のページ送りなどでキーを使ったときはプレビュー自体は動かないので、本文への追従を続ける。
              if (!event.defaultPrevented && SCROLL_KEYS.has(event.key)) pauseByHand();
            }}
            onPointerDown={(event) => {
              // スクロールバーをつかんだ（中身の文字や図、欄の余白を押したときは止めない）
              const pane = event.currentTarget;
              if (event.target === pane && event.nativeEvent.offsetX >= pane.clientWidth) {
                pauseByHand();
              }
            }}
          >
            {preview.shown === null && preview.status !== 'failed' && (
              <p className="text-muted">{t('creatingPreview')}</p>
            )}
            {preview.shown !== null && hasNumberedFiles(preview.shown.html) && (
              <p role="note" className="mb-4 text-muted">
                {t('attachmentHint')}
              </p>
            )}
            {preview.shown !== null && <UnavailableFiles files={preview.shown.unavailable} />}
            {preview.shown !== null && (
              <BodyHtml
                ref={previewContent}
                // 作り直しが長引く間は、前の中身だと分かるよう薄くする。すぐ終わるときは、ちらつくので薄くしない
                className={`note-body ${inRow && updating ? 'opacity-60 transition-opacity delay-300' : ''}`}
                lang={bodyLang(preview.shown.converted)}
                html={preview.shown.html}
              />
            )}
          </section>
          {side && failure}
        </div>
      </div>
    </div>
  );
}
