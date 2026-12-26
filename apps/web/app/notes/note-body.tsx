'use client';

import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { isDefinedError, safe } from '@orpc/client';
import { EditorView } from 'codemirror';
import { useTranslations } from 'next-intl';
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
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
  RefreshIcon,
  SyncIcon,
  TocIcon,
  ZapIcon,
} from '../../components/ui/icons';
import { Menu, MenuActionItem, MenuContent, MenuNote, MenuTrigger } from '../../components/ui/menu';
import { Tabs, TabsList, TabsTab } from '../../components/ui/tabs';
import { Toggle } from '../../components/ui/toggle';
import type { Words } from '../../i18n/words';
import { browserApi } from '../../lib/api';
import { type ApiErrorMessage, useApiErrorMessage } from '../../lib/api-error-message';
import { sharingFiles, withCards } from '../../lib/body-cards';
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
import type { BodyWords } from '../../lib/note-display';
import {
  type PreviewView,
  previewFailure,
  previewUpdates,
  type Rendered,
} from '../../lib/preview-updates';
import {
  markUnavailableImages,
  type UnavailableFile,
  unavailableFiles,
} from '../../lib/unavailable-files';
import { useBodyWords } from '../../lib/use-body-words';
import { BodyHtml } from '../body-html';
import { FailureMessage } from '../failure-message';
import { alert } from '../styles';
import { localStore } from './edit-position';
import { UnavailableFiles } from './unavailable-files';

/**
 * プレビューに出すもの。公開するときと同じ変換で作った HTML を、読む画面と同じ見た目（.note-body）で出す。
 * unavailable は本文が使っているのに書いている人が読めない添付（差し替えか削除を案内する）。converted は変換の結果のまま（カードを埋める前）の HTML
 */
interface Shown {
  html: string;
  converted: string;
  unavailable: UnavailableFile[];
}

/**
 * 書いている本文を API で変換する（POST /preview）。変換も無害化も API が公開時と同じやり方でする。
 * 本文欄のプレビューと、公開の確認（見た目に html、開けないリンクに converted）の両方に使う
 */
export async function renderPreview(
  markdown: string,
  words: BodyWords,
  t: Words<'BodyEditor'>,
  errorMessage: ApiErrorMessage,
  idPrefix?: string,
): Promise<Rendered<Shown>> {
  const result = await safe(browserApi.preview({ markdown, idPrefix }));
  if (result.error === null) {
    const cardApi = sharingFiles(browserApi);
    // ノートとファイルのカードは読む画面と同じく、書いている人に読めるものだけを埋める
    const [html, unavailable] = await Promise.all([
      withCards(result.data.html, cardApi, words),
      unavailableFiles(result.data.html, (id) => cardApi.attachments.get({ id })),
    ]);
    return {
      kind: 'shown',
      value: {
        html: markUnavailableImages(html, unavailable, words.cards, words.locale),
        converted: result.data.html,
        unavailable,
      },
    };
  }
  return previewFailure(
    errorMessage(result.error, t('offline')),
    isDefinedError(result.error) && result.error.code === 'BODY_TOO_COMPLEX',
    t,
  );
}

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
  label,
  previewIdPrefix,
  userId,
  markdown,
  editorArea,
  uploading,
  sideBySide = true,
  headingMenu = true,
  editorTools,
  status,
  children,
}: {
  /** 欄の名前。タブとプレビューの読み上げの名前に使う。渡さなければノートの本文 */
  label?: string;
  /** プレビューの HTML の id の前に付ける文字。ほかの本文と同じページに出す欄（コメント）で、id を重ねないために渡す */
  previewIdPrefix?: string;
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
      (markdown) => renderPreview(markdown, words, t, errorMessage, previewIdPrefix),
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
    return Number.parseFloat(getComputedStyle(bar).top) + bar.offsetHeight + find;
  };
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
    const tree = ensureSyntaxTree(view.state, view.state.doc.length, 200) ?? syntaxTree(view.state);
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

  // 狭い画面では、「見出し」と検索と保存の状態まで 1 段に収めるため、タブと「見出し」の部品を減らす
  const tabIcon = headingMenu ? 'max-sm:hidden' : undefined;
  const updating = preview.status === 'updating';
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
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {/*
        広い画面ではヘッダー（layout.tsx の h-17.5）の下に、狭い画面ではヘッダーが残らないので画面の上端に残す。
        プレビューの操作もこの行に置き、プレビューの欄の上には置かない（並べている間は 2 列にしてプレビューの上に置く）。
        こうして本文とプレビューの欄を同じ高さから始める
      */}
      <div
        ref={toolbar}
        data-body-bar=""
        className={`sticky top-0 z-5 bg-bg py-1 sm:top-17.5 ${side ? 'grid grid-cols-2 gap-6' : 'flex flex-wrap items-center justify-between gap-2'}`}
      >
        <div className="flex flex-wrap items-center gap-2 max-sm:gap-1">
          {!side && (
            <Tabs value={tab} onValueChange={(next) => next !== null && switchTab(next)}>
              <TabsList aria-label={t('view', { label: label ?? t('body') })}>
                <TabsTab value="write">
                  <PenIcon className={tabIcon} />
                  {t('write')}
                </TabsTab>
                {/* 送っている最中の画像はまだ本文になく、失敗のわけも書くタブに出るので、送り終えるまで開かせない */}
                <TabsTab value="preview" disabled={tab === 'write' && uploading > 0}>
                  <EyeIcon className={tabIcon} />
                  {t('preview')}
                </TabsTab>
              </TabsList>
            </Tabs>
          )}
          {headingMenu && (
            <Menu
              onOpenChange={(open) => open && loadHeadings()}
              onOpenChangeComplete={(open) => !open && jump()}
            >
              <MenuTrigger className={buttonClass('default', 'small')}>
                <TocIcon />
                <span className="max-sm:sr-only">{t('headings')}</span>
                <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 max-sm:hidden">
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
              pressed={side}
              onPressedChange={(pressed) => chooseLayout(pressed ? 'side' : 'tabs')}
            >
              <ColumnsIcon />
              {t('sideBySide')}
            </Toggle>
          )}
          {status}
        </div>
        {previewShown && (
          <div className="flex flex-wrap items-center justify-end gap-2 text-meta text-muted">
            <p role="status" className="m-0">
              {updating && t('updating')}
              {!updating && preview.outdated && preview.status !== 'failed' && t('outdated')}
            </p>
            {/* 欄を送っていてもわかるよう、失敗したことだけをここにも短く出す（わけは欄のそば。failure） */}
            {preview.status === 'failed' && <p className="m-0 text-danger">{t('updateFailed')}</p>}
            {(preview.status === 'failed' || !preview.auto) && (
              <Button size="small" disabled={updating} onClick={updates.refresh}>
                <RefreshIcon />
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
            <Toggle tone="accent" pressed={preview.auto} onPressedChange={updates.setAuto}>
              <ZapIcon />
              {t('auto')}
            </Toggle>
          </div>
        )}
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
            side ? 'sticky top-31 flex max-h-[calc(100vh-10rem)] min-w-0 flex-col' : 'min-w-0'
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
              if (SCROLL_KEYS.has(event.key)) pauseByHand();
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
            {preview.shown !== null && <UnavailableFiles files={preview.shown.unavailable} />}
            {preview.shown !== null && (
              <BodyHtml
                ref={previewContent}
                className="note-body"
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
