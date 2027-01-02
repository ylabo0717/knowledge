'use client';

import { startCompletion } from '@codemirror/autocomplete';
import { undo } from '@codemirror/commands';
import type { EditorState, Extension, Range, StateCommand } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  type Rect,
  showTooltip,
  type TooltipView,
  tooltips,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  BoldIcon,
  CheckIcon,
  CodeIcon,
  HeadingIcon,
  LinkIcon,
  SparklesIcon,
  TableIcon,
  XIcon,
} from '../../components/ui/icons';
import {
  Toolbar,
  ToolbarButton,
  type ToolbarController,
  ToolbarToggle,
} from '../../components/ui/toolbar';
import type { Words } from '../../i18n/words';
import { embeddableFiles, toggleEmbed } from '../../lib/body-files';
import { type BodyImage, photoImages } from '../../lib/body-images';
import { diagramImages } from '../../lib/diagram';
import { formats, insertButtonAt, shortcutLabel, toolbarShown } from '../../lib/markdown-commands';
import { tablesIn } from '../../lib/markdown-table';
import {
  convertTableOffer,
  dismissTableOffer,
  type TableOffer,
  tableOffer,
} from '../../lib/paste-commands';
import {
  buttonSide,
  type NameOf,
  pendingMark,
  replacing,
  samePending,
} from '../../lib/pending-images';
import { HANDLE_SPACE, visibleArea } from '../../lib/selection-place';
import { treeGrew, treeIfReady, treeSoFar, treeUpTo } from '../../lib/syntax-tree';
import { readTableSource, type TableSource } from '../../lib/table-grid';

/**
 * 書く画面のエディターに出す入口。書式と挿入は lib/markdown-commands.ts、貼り付けは lib/paste-commands.ts の編集処理を使う。
 * - 文字を選んだときの書式のツールバー（CodeMirror の tooltip に React の部品を入れる）
 * - カーソルのある空の行の「挿入」（押すと、行頭の / と同じ候補を開く）
 * - 本文の図の後ろの「図を編集」、画像の後ろの「画像を編集」、表の区切りの行の後ろの「表を編集」
 * - PDF などのファイルだけの行の後ろの「本文の中に表示」「カードで表示」
 * - セルの範囲を貼ったときの「表にする」の案内（書式のツールバーと同じく tooltip に React の部品を入れる）
 */

/** 文字を選んだときのツールバーに並べる書式とアイコン */
const toolbarFormats = [
  { name: 'bold', icon: <BoldIcon /> },
  { name: 'link', icon: <LinkIcon /> },
  { name: 'code', icon: <CodeIcon /> },
  { name: 'heading', icon: <HeadingIcon /> },
] as const;

/** 書式のツールバーを入れる場所。CodeMirror が選択に合わせて動かす */
export interface ToolbarHost {
  dom: HTMLElement;
  view: EditorView;
}

/** 選択が描いた範囲の外にあるときの座標。CodeMirror は画面の外のツールバーを隠す */
const OUTSIDE: Rect = { left: 0, right: 0, top: -1e4, bottom: -1e4 };

/** 選んだ範囲を囲む四角。ツールバーを文字に重ねないよう、この上か下に置く */
function selectionRect(view: EditorView): Rect {
  const { from, to } = view.state.selection.main;
  const start = view.coordsAtPos(from, 1) ?? view.coordsAtPos(to, -1);
  const end = view.coordsAtPos(to, -1) ?? start;
  if (start === null || end === null) return OUTSIDE;
  return { left: start.left, right: start.right, top: start.top, bottom: end.bottom };
}

/**
 * 文字を選んでいる間、書式のツールバーを出す場所を作り、onHost に渡す（選択がなくなったら null）。
 * マウスでは選択の上に出す。指で操作する画面では、OS のメニュー（選択の上）と選択のつまみ（選択の下）を隠さないよう、つまみの下に離して出す。
 * 本文にもツールバーにもフォーカスがないときは globals.css で隠す
 */
export function selectionToolbar(onHost: (host: ToolbarHost | null) => void): Extension {
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const create = (view: EditorView): TooltipView => {
    const dom = document.createElement('div');
    dom.className = 'cm-selection-toolbar';
    return {
      dom,
      offset: { x: 0, y: touch ? HANDLE_SPACE : 6 },
      getCoords: () => selectionRect(view),
      mount: () => onHost({ dom, view }),
      destroy: () => onHost(null),
    };
  };
  return [
    toolbarShown,
    showTooltip.compute(['selection', toolbarShown], (state) =>
      state.field(toolbarShown) ? { pos: state.selection.main.head, above: !touch, create } : null,
    ),
  ];
}

/** ツールバーと候補を、見えている範囲に出す */
export const visibleTooltipSpace = tooltips({ tooltipSpace: visibleArea });

/**
 * 文字を選んだときの書式のツールバー。ボタンはキーボードのショートカットと同じ処理を使い、title と aria-keyshortcuts でショートカットを知らせる。
 * マウスで押しても本文からフォーカスを移さず、選んだ文字を残す。キーボードでは本文で Alt+F10 を押すと入り、Esc で本文に戻る
 */
export function SelectionToolbar({
  view,
  controller,
  onReview,
}: {
  view: EditorView;
  controller: ToolbarController;
  /** 選んだ文のレビューを AI に頼む画面を開く。頼めなければ、ボタンを出さない */
  onReview?: () => void;
}) {
  const t = useTranslations('BodyEditor');
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <Toolbar
      aria-label={t('formatToolbar')}
      controller={controller}
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        view.focus();
      }}
    >
      {toolbarFormats.map(({ name, icon }) => {
        const format = formats[name];
        const label = t(`format.${name}`);
        const shortcut = shortcutLabel(format.key, mac);
        return (
          <ToolbarButton
            key={name}
            title={t('formatHint', { label, shortcut: shortcut.text })}
            aria-keyshortcuts={shortcut.aria}
            onClick={() => {
              format.run(view);
              view.focus();
            }}
          >
            {icon}
            {/* AI レビューが並ぶと、狭い幅では名前が折れる */}
            <span className={onReview && 'max-sm:sr-only'}>{label}</span>
          </ToolbarButton>
        );
      })}
      {onReview && (
        <ToolbarButton title={t('reviewHint')} onClick={onReview}>
          <SparklesIcon />
          {t('review')}
        </ToolbarButton>
      )}
    </Toolbar>
  );
}

/** 空の行の「挿入」。押しても本文からフォーカスを移さず、カーソルの場所で候補を開く */
class InsertButton extends WidgetType {
  constructor(readonly t: Words<'BodyEditor'>) {
    super();
  }

  eq(other: InsertButton) {
    return other.t === this.t;
  }

  toDOM(view: EditorView) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-insert-button';
    // アイコンは globals.css が付ける
    button.textContent = this.t('insert');
    // 本文の中の部品なので Tab では止まらない（キーボードでは行頭の / か Ctrl+Space で同じ候補を開く）
    button.tabIndex = -1;
    button.title = this.t('insertHint');
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => startCompletion(view));
    return button;
  }
}

/** 空の行に「挿入」の部品を置く拡張 */
export const insertButton = (t: Words<'BodyEditor'>): Extension => {
  const widget = Decoration.widget({ widget: new InsertButton(t), side: 1 });
  const decorations = (view: EditorView): DecorationSet => {
    const at = insertButtonAt(view.state, view.hasFocus);
    return at === null ? Decoration.none : Decoration.set(widget.range(at));
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = decorations(view);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.focusChanged) {
          this.decorations = decorations(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
};

/** 画面に出ている範囲（from〜to）ごとに、widgets が返す部品を本文の間に置く拡張。null なら、出ている部品をそのまま残す */
function visibleWidgets(
  widgets: (view: EditorView, from: number, to: number) => Range<Decoration>[] | null,
): Extension {
  const decorations = (view: EditorView, shown: DecorationSet): DecorationSet => {
    const found = view.visibleRanges.map(({ from, to }) => widgets(view, from, to));
    return found.includes(null)
      ? shown
      : Decoration.set(
          found.flatMap((w) => w ?? []),
          true,
        );
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = decorations(view, Decoration.none);
      }

      update(update: ViewUpdate) {
        // 長い本文では、見えている所の解析が後から終わる
        if (
          update.docChanged ||
          update.viewportChanged ||
          treeGrew(update) ||
          !samePending(update.startState, update.state)
        ) {
          this.decorations = decorations(update.view, this.decorations.map(update.changes));
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/** 本文の画像の後ろの、編集を始めるボタン（「図を編集」「画像を編集」）。本文の文字は変えない */
class EditImageButton extends WidgetType {
  constructor(
    private readonly kind: EditableKind,
    private readonly url: string,
  ) {
    super();
  }

  override eq(other: EditImageButton) {
    return other.kind.className === this.kind.className && other.url === this.url;
  }

  toDOM(view: EditorView) {
    const { className, label, find, edit } = this.kind;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    // アイコンは globals.css が付ける
    button.textContent = label;
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      if (view.state.readOnly) return;
      // 前に文字を書き足しても作り直されないので、押したときの場所で画像を探す
      const at = view.posAtDOM(button);
      const image = find(view.state, at, at).find((found) => found.at === at);
      if (image !== undefined) edit(image);
    });
    return button;
  }
}

/**
 * 本文の画像の後ろの小さな写真。並んだ URL の文字では、どれがどの写真か分からないため。本文の文字は変えない。
 * 大きさは globals.css が決めておき、読み込みを終えても行の高さが動かないようにする
 */
class Thumbnail extends WidgetType {
  constructor(private readonly url: string) {
    super();
  }

  /** 中身は /files/{ID}/ までで決まる。後ろの名前を直している間に、同じ写真を 1 文字ごとに読み込み直さない */
  private get file() {
    return this.url.slice(0, this.url.lastIndexOf('/'));
  }

  override eq(other: Thumbnail) {
    return other.file === this.file;
  }

  /** 前に改行が入る（globals.css の ::before） */
  override get lineBreaks() {
    return 1;
  }

  toDOM(view: EditorView) {
    const box = document.createElement('span');
    box.className = 'cm-thumbnail';
    const image = document.createElement('img');
    // 何の写真かは、すぐ前の記法の文字が伝える
    image.alt = '';
    image.decoding = 'async';
    image.draggable = false;
    image.addEventListener('error', () => {
      box.hidden = true;
      view.requestMeasure();
    });
    image.src = this.url;
    box.append(image);
    return box;
  }
}

/** 書く画面で編集できる画像の種類ごとの、本文での探し方とボタン */
interface EditableKind {
  className: string;
  label: string;
  find: typeof diagramImages;
  edit: (image: BodyImage) => void;
}

/**
 * 本文の図（書く画面で描いて入れたもの）の後ろに「図を編集」を、そのほかの編集できる画像の後ろに「画像を編集」を、小さな写真と並べて置く。
 * GIF は編集できないので、小さな写真も出さない（書いている横で動き続けるのも避けられる）。
 * 編集した画像を送っている間と送れなかったときは、ボタンの場所に印を出し、重ねて編集させない
 */
export function imageTools(
  edit: { diagram: (image: BodyImage) => void; photo: (image: BodyImage) => void },
  nameOf: NameOf,
  t: Words<'BodyEditor'>,
): Extension {
  const kinds: EditableKind[] = [
    {
      className: 'cm-edit-diagram',
      label: t('diagram.edit'),
      find: diagramImages,
      edit: edit.diagram,
    },
    { className: 'cm-edit-photo', label: t('photo.edit'), find: photoImages, edit: edit.photo },
  ];
  return visibleWidgets((view, from, to) => {
    // 解析が間に合わなければ、いまの写真を残して続きを待つ。消すと、写真の行の高さの分だけ、打っている行が上下に動く
    if (treeIfReady(view.state, to) === null) return null;
    return kinds.flatMap((kind) =>
      kind.find(view.state, from, to).flatMap((image) => {
        const waiting = replacing(view.state, image);
        const tool = waiting
          ? pendingMark(waiting, nameOf, t)
          : new EditImageButton(kind, image.url);
        const side = buttonSide(view.state, image.at);
        return [new Thumbnail(image.url), tool].map((widget) =>
          Decoration.widget({ widget, side }).range(image.at),
        );
      }),
    );
  });
}

/** 本文の表の区切りの行（| --- | --- |）の後ろの「表を編集」。押すと、その表の升目の画面を開く */
class EditTableButton extends WidgetType {
  constructor(
    private readonly edit: (table: TableSource) => void,
    private readonly t: Words<'BodyEditor'>,
  ) {
    super();
  }

  override eq() {
    return true;
  }

  toDOM(view: EditorView) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-edit-table';
    // アイコンは globals.css が付ける
    button.textContent = this.t('table.edit');
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      if (view.state.readOnly) return;
      const at = view.posAtDOM(button);
      const [table] = tablesIn(view.state, at, at, treeUpTo(view.state, at));
      if (table !== undefined) this.edit(readTableSource(view.state, table));
    });
    return button;
  }
}

/** 本文の表に「表を編集」を置く。押すと、いまの本文から読んだ表で edit を呼ぶ */
export function editTableButtons(
  edit: (table: TableSource) => void,
  t: Words<'BodyEditor'>,
): Extension {
  const widget = Decoration.widget({ widget: new EditTableButton(edit, t), side: 1 });
  return visibleWidgets((view, from, to) =>
    tablesIn(view.state, from, to, treeSoFar(view.state)).map(({ delimiter }) =>
      widget.range(delimiter.to),
    ),
  );
}

/** ファイルだけの行の後ろの、カードと本文の中の表示を切り替えるボタン */
class ToggleEmbedButton extends WidgetType {
  constructor(
    private readonly action: 'file.card' | 'file.embed' | 'file.separate',
    private readonly t: Words<'BodyEditor'>,
  ) {
    super();
  }

  override eq(other: ToggleEmbedButton) {
    return other.action === this.action;
  }

  toDOM(view: EditorView) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-toggle-embed';
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      if (view.state.readOnly) return;
      const at = view.posAtDOM(button);
      const file = embeddableFiles(view.state, at, at).find(({ to }) => to === at);
      if (file !== undefined) view.dispatch(toggleEmbed(file));
    });
    this.updateDOM(button);
    return button;
  }

  // 切り替えてもボタンを作り直さず、キーボードで押したときのフォーカスを残す
  override updateDOM(button: HTMLElement) {
    // アイコンは globals.css が付ける
    button.textContent = this.t(this.action);
    return true;
  }
}

/** 本文の動画・PDF・Word・PowerPoint だけの行に、カードと本文の中の表示を切り替えるボタンを置く */
export function toggleEmbedButtons(t: Words<'BodyEditor'>): Extension {
  return visibleWidgets((view, from, to) =>
    embeddableFiles(view.state, from, to).map((file) =>
      Decoration.widget({
        widget: new ToggleEmbedButton(
          file.separate ? 'file.separate' : file.embedded ? 'file.card' : 'file.embed',
          t,
        ),
        side: buttonSide(view.state, file.to),
      }).range(file.to),
    ),
  );
}

/** 「表にする」の案内を入れる場所と、出ている案内 */
export interface TableOfferHost {
  dom: HTMLElement;
  view: EditorView;
  offer: TableOffer;
}

/**
 * 「表にする」の案内が出ている間、貼った範囲の上に案内を出す場所を作り、onHost に渡す（閉じたら null）。
 * 貼ったあとは範囲の下（カーソルの行）に書き続け、指で操作する画面ではその下にキーボードが出るので、上に出してどちらも隠さない（上に場所がなければ下に出る）。
 * 続けて貼って案内が替わったら、新しい案内で onHost を呼び直す。本文にも案内にもフォーカスがないときは globals.css で隠す
 */
export function tableOfferBar(onHost: (host: TableOfferHost | null) => void): Extension {
  const create = (view: EditorView): TooltipView => {
    const dom = document.createElement('div');
    dom.className = 'cm-table-offer';
    let shown: TableOffer | null = null;
    const show = (state: EditorState) => {
      const offer = state.field(tableOffer);
      if (
        offer === null ||
        offer === shown ||
        (offer.kind === 'cells' && shown?.kind === 'cells' && offer.rows === shown.rows)
      )
        return;
      shown = offer;
      onHost({ dom, view, offer });
    };
    return {
      dom,
      offset: { x: 0, y: 6 },
      mount: () => show(view.state),
      update: (update) => show(update.state),
      destroy: () => onHost(null),
    };
  };
  return [
    tableOffer,
    showTooltip.compute([tableOffer], (state) => {
      const offer = state.field(tableOffer);
      return offer === null ? null : { pos: offer.from, above: true, create };
    }),
  ];
}

/** 案内の行と列の数（「3行×2列」） */
export const tableOfferSize = (
  { rows }: Extract<TableOffer, { kind: 'cells' }>,
  t: Words<'BodyEditor'>,
) => t('tableSize', { rows: rows.length, columns: rows[0]?.length ?? 0 });

/**
 * セルの範囲を貼ったときの「表にする」の案内。「表にする」は 1 行目を見出しにするかを「1 行目を見出しにする」で選ぶ（はじめは見出しにする）。
 * 記号を見本として載せるならコードにする。Markdown のままなら閉じる。変換の結果には「変換前の文字に戻す」を付け、1 列を文字で貼ったときは結果だけを知らせる。マウスで押しても本文からフォーカスを移さない。キーボードでは本文で Alt+F10 を押すと入り、Esc で閉じて本文に戻る
 */
export function TableOfferBar({
  host: { view, offer },
  controller,
}: {
  host: TableOfferHost;
  controller: ToolbarController;
}) {
  const t = useTranslations('BodyEditor');
  const [header, setHeader] = useState(true);
  const run = (command: StateCommand) => {
    command(view);
    view.focus();
  };
  return (
    <Toolbar
      aria-label={t('tableToolbar')}
      controller={controller}
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        run(dismissTableOffer);
      }}
    >
      {offer.kind === 'cells' ? (
        <>
          <span className="basis-full px-2">{t('pasteChoice')}</span>
          <ToolbarButton onClick={() => run(convertTableOffer(header ? 'header' : 'table'))}>
            <TableIcon className="max-sm:hidden" />
            {t('toTable', { offer: tableOfferSize(offer, t) })}
          </ToolbarButton>
          <ToolbarToggle pressed={header} onPressedChange={setHeader}>
            {/* 押してあるかを色のほかに印でも見せる。幅を変えないよう、外しても場所を残す */}
            <CheckIcon className={header ? undefined : 'invisible'} />
            {t('header')}
          </ToolbarToggle>
          <ToolbarButton onClick={() => run(convertTableOffer('code'))}>
            {t('toCode')}
          </ToolbarButton>
          <ToolbarButton title={t('keepMarkdownHint')} onClick={() => run(dismissTableOffer)}>
            {t('keepMarkdown')}
          </ToolbarButton>
        </>
      ) : (
        <>
          <span className="px-2">{t(offer.kind)}</span>
          {offer.kind !== 'singleColumn' && (
            <>
              <span className="basis-full px-2">{t('restoreHint', { kind: offer.kind })}</span>
              <ToolbarButton
                onClick={() => {
                  if (view.state.field(tableOffer) === offer && !view.state.readOnly) run(undo);
                }}
              >
                {t('restorePaste')}
              </ToolbarButton>
            </>
          )}
          <ToolbarButton aria-label={t('closePaste')} onClick={() => run(dismissTableOffer)}>
            <XIcon />
          </ToolbarButton>
        </>
      )}
    </Toolbar>
  );
}
