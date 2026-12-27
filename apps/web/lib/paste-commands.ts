import { invertedEffects, isolateHistory } from '@codemirror/commands';
import {
  type ChangeDesc,
  type ChangeSet,
  type EditorState,
  type StateCommand,
  StateEffect,
  StateField,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import {
  BELOW_TABLE,
  belowTable,
  blockPadding,
  lineEndBefore,
  linkSpec,
} from './markdown-commands';
import { WIKI_LINK } from './markdown-syntax';
import { insideCode } from './note-completion';
import type { RichText } from './rich-markdown';
import { treeUpTo } from './syntax-tree';
import {
  linkDestination,
  parseCellRange,
  pastedCode,
  pastedUrl,
  tableMarkdown,
} from './text-paste';

/**
 * 書く画面に文字を貼り付けたときの編集処理。判定は lib/text-paste.ts の純粋な関数で、ここはエディターの状態に当てる。
 * - 文字を選んで 1 つの URL を貼ると、選んだ文字を表示名にしたリンクにする（選択ツールバーのリンクと同じ編集処理）
 * - 表計算ソフトのセルの範囲を貼ると、変換前の文字を Markdown として入れる。表かコードを選んだときだけ置き換える
 * - 書式つきの文章（Web の記事や Word の文書）を貼ると、書式を保った Markdown にする。変換は lib/rich-markdown.ts
 * リンクと表は 1 回の取り消しで戻る。書式つきの文章は、1 回目で書式のない文字に、2 回目で貼る前に戻る
 */

/** 貼り付けたもの。plain は書式なし貼り付け（Ctrl+Shift+V）で貼ったか */
export interface PastedText {
  text: string;
  html: string;
  plain: boolean;
}

/** 貼り付けた HTML（と一緒に運ばれた文字）を Markdown にする道具。文字のまま貼るほうがよいものと、道具を読み込む前は null */
export type ToRichText = (html: string, text: string) => RichText | null;

/** 表にする範囲（cells）か、貼り付けの結果を知らせる位置 */
export type TableOffer =
  | CellOffer
  | { kind: 'singleColumn' | 'tableConverted' | 'codeConverted' | 'richConverted'; from: number };
interface CellOffer {
  kind: 'cells';
  from: number;
  to: number;
  rows: readonly (readonly string[])[];
  /** 表にするときは範囲から外す末尾の改行。コードはコピー元の文字をそのまま写せるように残す。 */
  ending: string;
}

/** 案内の範囲を、あとの変更に合わせて写す（取り消しの履歴に残った効果も写す）。範囲が消えたら効果も捨てる */
const mapOffer = (offer: CellOffer, mapping: ChangeDesc): CellOffer | undefined => {
  const from = mapping.mapPos(offer.from, 1);
  const to = mapping.mapPos(offer.to, -1);
  return from < to ? { ...offer, from, to } : undefined;
};
const offered = StateEffect.define<CellOffer>({ map: mapOffer });
const notice = StateEffect.define<Exclude<TableOffer, CellOffer>>();
const converted = StateEffect.define<CellOffer>({ map: mapOffer });
const dismissed = StateEffect.define<null>();

/**
 * 変更が案内の範囲のセルの値を変えるか。範囲の中を変えたときのほか、範囲の端に足した文字が改行で区切られずに端のセルに続くとき
 * （最後のセルのすぐ後ろに打つ、最後の行のあとの改行を消すなど）も変える。
 * 範囲の端で改行する（貼ってすぐ Enter）のは変えない
 */
function editsCells(offer: CellOffer, changes: ChangeSet): boolean {
  let edited = false;
  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const text = inserted.toString();
    if (
      (fromA < offer.to && toA > offer.from) ||
      (fromA === offer.to && !text.startsWith('\n')) ||
      (toA === offer.from && !text.endsWith('\n'))
    ) {
      edited = true;
    }
  });
  return edited;
}

/**
 * 範囲のセルを変えたら、古い範囲を表にしないように案内を閉じる。変換後の「変換前の文字に戻す」は直前の操作だけを戻すため、本文が変わらない画像の添付でも閉じる。
 * 表やコードにしたあとで取り消すと、変換前の文字に戻って案内がまた出る
 */
export const tableOffer = StateField.define<TableOffer | null>({
  create: () => null,
  update(offer, tr) {
    let next = offer;
    if (next && next.kind !== 'cells' && tr.isUserEvent('input')) next = null;
    if (next !== null && tr.docChanged) {
      next =
        next.kind !== 'cells' || editsCells(next, tr.changes)
          ? null
          : (mapOffer(next, tr.changes) ?? null);
    }
    for (const effect of tr.effects) {
      if (effect.is(offered) || effect.is(notice)) next = effect.value;
      if (effect.is(dismissed)) next = null;
    }
    return next;
  },
  provide: () =>
    invertedEffects.of((tr) =>
      tr.effects.flatMap((effect) => (effect.is(converted) ? [offered.of(effect.value)] : [])),
    ),
});

/** リンクの表示名に入れられない構文（リンク・画像・URL） */
const NOT_IN_LINK = new Set(['Link', 'Image', 'URL', 'Autolink', WIKI_LINK]);
/** ブロックの記号（見出しの # と ===、リストの - と 1.、引用の >、タスクの [ ]、表の |） */
const BLOCK_MARKS = new Set([
  'HeaderMark',
  'ListMark',
  'QuoteMark',
  'TaskMarker',
  'TableDelimiter',
]);
/** すぐ後ろに空白が要る記号。範囲が記号のすぐ後ろから始まると、[ が記号に付いて見出し・リスト・タスクでなくなる（`##[ 手順]`） */
const SPACED_MARKS = new Set(['HeaderMark', 'ListMark', 'TaskMarker']);

/**
 * from〜to の文字をリンクの表示名にできるか。コードの中、リンクの中かリンクを含む範囲、強調などの途中で始まるか終わる範囲、
 * 段落などのブロックをまたぐ範囲、ブロックの記号を含む範囲は、囲むと記法が崩れるのでできない
 */
function linkable(state: EditorState, from: number, to: number): boolean {
  const tree = treeUpTo(state, to);
  if (insideCode(tree, from)) return false;
  let ok = true;
  tree.iterate({
    from,
    to,
    enter: (node) => {
      if (BLOCK_MARKS.has(node.name) && node.from < to) {
        if (node.to > from || (node.to === from && SPACED_MARKS.has(node.name))) ok = false;
      }
      if (node.to <= from || node.from >= to) return false;
      if (NOT_IN_LINK.has(node.name)) ok = false;
      // 段落・見出し・リスト項目などは、範囲をまるごと含むときだけ通す。範囲がブロックをまたぐと、表示名が途中で切れる
      if (node.type.is('Block')) {
        if (from < node.from || to > node.to) ok = false;
        return ok;
      }
      if (from <= node.from && node.to <= to) return ok;
      // 範囲が構文の一部にかかるなら、構文の中身（両端の ** などの記号を除く）に収まっていなければ、範囲の端が構文をまたぐ
      const { firstChild: open, lastChild: close } = node.node;
      const marked =
        open !== null &&
        close !== null &&
        open.from !== close.from &&
        /Mark$/.test(open.name) &&
        open.name === close.name &&
        open.from === node.from &&
        close.to === node.to;
      const [start, end] = marked ? [open.to, close.from] : [node.from, node.to];
      if (from < start || to > end) ok = false;
      return ok;
    },
  });
  return ok;
}

/**
 * 選んだ文字を、貼った URL へのリンクにする変更。表示名にする文字がない範囲（選んでいない、空白と改行だけを選んだ）があるとき、
 * 選んだのが URL のとき、リンクにできない範囲（linkable）のときは null（URL で置き換える既定の貼り付けに任せる）
 */
function linkPasteSpec(state: EditorState, url: string): TransactionSpec | null {
  const ok = state.selection.ranges.every((range) => {
    // リンクで囲むのと同じ範囲（行を選んだときは次の行の頭を除く）で確かめる
    const to = lineEndBefore(state, range);
    const label = state.sliceDoc(range.from, to);
    return label.trim() !== '' && pastedUrl(label) === null && linkable(state, range.from, to);
  });
  if (!ok) return null;
  return {
    ...linkSpec(state, linkDestination(url)),
    scrollIntoView: true,
    userEvent: 'input.paste',
  };
}

/**
 * 表にできる範囲は「表にする」を案内し、ほかは書式を保つ。1 列の表は文書の割り付けにも使われるので、書式の変換がなければ文字のままと知らせる。
 */
function pasteContent(
  state: EditorState,
  pasted: PastedText,
  toRich: ToRichText,
): readonly Transaction[] | null {
  const { text, html } = pasted;
  const { ranges, main } = state.selection;
  if (ranges.length > 1 || insideCode(treeUpTo(state, main.from), main.from)) return null;
  // エディターと同じく改行を \n にそろえてから読み、範囲の位置を本文に合わせる
  const insert = state.toText(text).toString();
  const range = parseCellRange(insert, html);
  if (range.kind === 'text') {
    const rich = toRich(html, text);
    if (rich) return richPasteTransactions(state, pasted, rich);
    if (range.reason !== 'single-column' || !insert.trim().includes('\n')) return null;
  }
  return [
    state.update({
      changes: { from: main.from, to: main.to, insert },
      selection: { anchor: main.from + insert.length },
      effects:
        range.kind === 'cells'
          ? offered.of({
              kind: 'cells',
              from: main.from,
              to: main.from + range.end,
              rows: range.rows,
              ending: insert.slice(range.end),
            })
          : notice.of({ kind: 'singleColumn', from: main.from }),
      scrollIntoView: true,
      userEvent: 'input.paste',
    }),
  ];
}

/**
 * 書式つきの文章を Markdown にして入れる変更。取り消しで書式だけを外せるよう、文字のまま入れる変更と、それを Markdown に
 * 置き換える変更に分ける。行の中に収まらない塊は行を分けて置き、前後の行に文字があれば空行を挟む。
 */
function richPasteTransactions(
  state: EditorState,
  { text, html }: PastedText,
  rich: RichText,
): readonly Transaction[] {
  const { main } = state.selection;
  const { from } = main;
  const insert = state.toText(text);
  const to = from + insert.length;
  const plain = state.update({
    changes: { from, to: main.to, insert },
    selection: { anchor: to },
    userEvent: 'input.paste',
  });
  // 数式を閉じる $ のすぐ後ろが数字か $ だと、公開の変換は数式の終わりと読まないので、空白を空ける
  const gap = rich.endsInMath && /[\d$]/.test(plain.state.sliceDoc(to, to + 1)) ? ' ' : '';
  const { before, after } = rich.inline
    ? { before: '', after: gap }
    : blockPadding(plain.state, from, to);
  // 表で終わるなら、続けて打った文が表の行にならないよう、空行を挟んだ行にカーソルを置く
  const below = rich.inline ? '' : belowTable(rich.markdown);
  const head = before + rich.markdown + below;
  const formatted = plain.state.update({
    changes: { from, to, insert: head + (below === '' ? after : '') },
    selection: { anchor: from + head.length },
    effects: /<table[\s>]/i.test(html) ? [notice.of({ kind: 'richConverted', from })] : [],
    // すぐ続けて打った文字と一緒に取り消さず、書式だけを外せるようにする
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    userEvent: 'input.paste',
  });
  return [plain, formatted];
}

/**
 * 貼り付けたものを入れる変更。1 つの URL、表計算ソフトのセルの範囲、書式つきの文章の順に見る。
 * どれでもないとき（書式なし貼り付けを含む）は null で、エディターの既定の貼り付け（文字のまま入れる）に任せる
 */
export function pasteTransactions(
  state: EditorState,
  pasted: PastedText,
  toRich: ToRichText,
): readonly Transaction[] | null {
  if (pasted.plain || state.readOnly) return null;
  const url = pastedUrl(pasted.text);
  if (url === null) return pasteContent(state, pasted, toRich);
  const link = linkPasteSpec(state, url);
  return link === null ? null : [state.update(link)];
}

/**
 * 案内の範囲を表かコードに置き換える。header なら 1 行目を見出しにする。どちらも行を分けて置き、前後の行に文字があれば空行を挟む。
 * 案内が出ていなければ何もしない
 */
export function convertTableOffer(format: 'header' | 'table' | 'code'): StateCommand {
  return ({ state, dispatch }) => {
    const offer = state.field(tableOffer, false);
    if (offer?.kind !== 'cells' || state.readOnly) return false;
    const { before, after: gap } = blockPadding(state, offer.from, offer.to);
    const { head } = state.selection.main;
    // 表計算ソフトの範囲は改行で終わることがあり、カーソルは次の空の行にある。その改行は空行になる
    const onNextLine = state.sliceDoc(offer.to, Math.max(offer.to, head)) === '\n';
    const inside = offer.from <= head && head <= offer.to;
    const after = inside ? BELOW_TABLE : onNextLine ? '\n' : gap;
    // 記法の見本では、書式を補ったセルではなくコピー元の文字を囲む。
    const code = format === 'code';
    // 囲みの手前に空白があると、その数だけ各行の字下げが失われるので、行頭から囲む。
    const padding =
      code && before === '' && state.doc.lineAt(offer.from).from < offer.from ? '\n' : before;
    const block = code
      ? pastedCode(state.sliceDoc(offer.from, offer.to) + offer.ending)
      : tableMarkdown(offer.rows, format === 'header');
    const changes = state.changes({
      from: offer.from,
      to: offer.to,
      insert: padding + block + after,
    });
    dispatch(
      state.update({
        changes,
        // 表の中とすぐ後ろにあったカーソルは、空行を挟んだ行へ（続けて打った文を表の行にしない）。外にあったカーソルはそのまま
        selection: state.selection.map(changes, 1),
        effects: [
          converted.of(offer),
          notice.of({ kind: code ? 'codeConverted' : 'tableConverted', from: offer.from }),
        ],
        // すぐ続けて打った文と一緒に取り消さず、変換だけを取り消せるようにする
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
        userEvent: 'input',
      }),
    );
    return true;
  };
}

/** 案内を閉じる（原文のまま残す）。出ていなければキーを通す */
export const dismissTableOffer: StateCommand = ({ state, dispatch }) => {
  if (!state.field(tableOffer, false)) return false;
  dispatch(state.update({ effects: dismissed.of(null) }));
  return true;
};

/** 本文で Alt+F10 を押したとき、案内に移る（focus を呼ぶ）。案内が出ていなければキーを通す */
export function focusTableOfferCommand(focus: () => void): StateCommand {
  return ({ state }) => {
    if (!state.field(tableOffer, false)) return false;
    focus();
    return true;
  };
}
