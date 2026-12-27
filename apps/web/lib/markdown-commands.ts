import { type CompletionSource, pickedCompletion } from '@codemirror/autocomplete';
import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Line,
  type SelectionRange,
  type StateCommand,
  StateField,
  type TransactionSpec,
} from '@codemirror/state';
import type { Words } from '../i18n/words';
import { insideCode } from './note-completion';
import { treeSoFar, treeUpTo } from './syntax-tree';

/**
 * 書く画面の書式の操作と挿入の候補。選択ツールバーとキーボードのショートカットは formats を、
 * 「挿入」と行頭の / は insertItems を使い、どの入口からも同じ編集処理で本文の Markdown を書き換える。
 * どの処理も 1 つの変更なので、1 回の取り消しで戻る
 */

/** 囲む記号の組 */
interface Fence {
  open: string;
  close: string;
}

const emphasis = (marker: string) => (): Fence => ({ open: marker, close: marker });

/**
 * 選んだ文字を囲むコードの記号。文字の中の ` の並びより長い ` で囲み、文字が ` で始まるか終わるなら空白を挟む
 * （CommonMark の決まり。読むときに空白を 1 つずつ外す）
 */
function codeFence(text: string): Fence {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = /^`|`$/.test(text) ? ' ' : '';
  return { open: fence + pad, close: pad + fence };
}

/**
 * 行の中の強調とコード。node は Markdown の構文木での名前、mark はその記号の名前、around は選んだ範囲と記号の間にあってよい文字、
 * padded は記号の内側の空白 1 つずつも記号として外すか、fence は選んだ文字を囲む記号
 */
const inlineMarks = {
  bold: {
    node: 'StrongEmphasis',
    mark: 'EmphasisMark',
    around: /^[*_]*$/,
    padded: false,
    fence: emphasis('**'),
  },
  italic: {
    node: 'Emphasis',
    mark: 'EmphasisMark',
    around: /^[*_]*$/,
    padded: false,
    fence: emphasis('*'),
  },
  code: { node: 'InlineCode', mark: 'CodeMark', around: /^[` ]*$/, padded: true, fence: codeFence },
};

export type InlineMark = keyof typeof inlineMarks;
type InlineMarkSpec = (typeof inlineMarks)[InlineMark];

/**
 * 選んだ範囲ごとに、記号で囲むか、囲んでいる記号を外す。
 * - 選んだ範囲がその書式の中身（ほかの強調の記号を挟んでもよい）か、記号を含めた全体なら、記号を外す
 * - そうでなければ囲み、元の文字を選んだままにする
 * - 何も選んでいなければ記号の組を入れ、カーソルをその間に置く
 *
 * 書式かどうかは記号の並びではなく、エディターの Markdown の構文木で見分ける。
 * `**b**` は太字だけなので斜体では外さず、`**a** and **b**` は 2 つの太字なので 1 つの組として外さない
 */
export function toggleInlineMark(mark: InlineMark): StateCommand {
  const spec = inlineMarks[mark];

  return ({ state, dispatch }) => {
    const changes = state.changeByRange((range) => {
      const { from } = range;
      const to = lineEndBefore(state, range);
      const marks = range.empty ? null : enclosingMarks(state, spec, from, to);
      if (marks !== null) {
        const unwrap = state.changes(marks);
        return {
          changes: unwrap,
          range: EditorSelection.range(unwrap.mapPos(from, 1), unwrap.mapPos(to, -1)),
        };
      }
      const { open, close } = spec.fence(state.sliceDoc(from, to));
      return {
        changes: wrap(state, from, to, open, close),
        range: EditorSelection.range(from + open.length, to + open.length),
      };
    });
    dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

/**
 * 選んだ範囲を囲む、いちばん内側の書式（spec の node のもの）の開く記号と閉じる記号の範囲。
 * 範囲と書式の端の間が（範囲が書式より外へ出ている側も含めて）spec の around の文字だけのときに囲むとみなす。なければ null
 */
function enclosingMarks(state: EditorState, spec: InlineMarkSpec, from: number, to: number) {
  const between = (a: number, b: number) =>
    spec.around.test(state.sliceDoc(Math.min(a, b), Math.max(a, b)));
  let found: { from: number; to: number }[] | null = null;
  treeUpTo(state, to).iterate({
    from,
    to,
    enter: (candidate) => {
      if (candidate.name !== spec.node) return;
      if (!between(candidate.from, from) || !between(to, candidate.to)) return;
      const open = candidate.node.firstChild;
      const close = candidate.node.lastChild;
      if (open?.name !== spec.mark || close?.name !== spec.mark || open === close) return;
      const inner = state.sliceDoc(open.to, close.from);
      const pad =
        spec.padded && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim() !== '' ? 1 : 0;
      found = [
        { from: open.from, to: open.to + pad },
        { from: close.from - pad, to: close.to },
      ];
    },
  });
  return found;
}

/**
 * from〜to を open と close で囲む変更。close は範囲の最後の 1 文字を置き換えて入れる。
 * 範囲の終わりで待っている添付（lib/pending-images.ts）は、その場所に足した文字の前に残るので、ただ足すと close の内側に入るが、
 * 置き換えた文字の後ろへは写る（開く記号の前の添付は、そのまま open の前に残る）
 */
function wrap(state: EditorState, from: number, to: number, open: string, close: string) {
  if (from === to) return [{ from, insert: open + close }];
  return [
    { from, insert: open },
    { from: to - 1, to, insert: state.sliceDoc(to - 1, to) + close },
  ];
}

/**
 * 選んだ範囲ごとに、選んだ文字を表示名にしたリンク `[文字](url)` にする変更。
 * カーソルは、まだ書くものがあればその場所（文字がなければ `[]` の中、url が空なら `()` の中）に、なければ `)` の後ろに置く
 */
export function linkSpec(state: EditorState, url: string) {
  return state.changeByRange((range) => {
    const { from, empty } = range;
    const to = lineEndBefore(state, range);
    const close = `](${url})`;
    const cursor = empty ? from + 1 : url === '' ? to + 3 : to + 1 + close.length;
    return { changes: wrap(state, from, to, '[', close), range: EditorSelection.cursor(cursor) };
  });
}

/**
 * 選んだ範囲ごとにリンクの記法を入れる。
 * 選んだ文字があれば `[文字]()` にして、URL を書く `()` の中にカーソルを置く。
 * なければ `[]()` を入れて、リンクの文字を書く `[]` の中にカーソルを置く
 */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  dispatch(state.update(linkSpec(state, ''), { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

/** 見出しの記号（行頭の # 1〜6 個と空白、または # だけの行） */
const HEADING_MARK = /^#{1,6}(?:[ \t]+|$)/;

/**
 * 選んだ行（カーソルの行）を ## の見出しにする。選んだ行がすべて見出しなら、見出しの記号を外す。
 * 複数の行を選んだときは空行を見出しにせず、もう見出しの行は段を変えない
 */
export const toggleHeading: StateCommand = ({ state, dispatch }) => {
  const lines = selectedLines(state);
  const targets = lines.length > 1 ? lines.filter((line) => line.text.trim() !== '') : lines;
  if (targets.length === 0) return false;
  const marks = targets.map((line) => HEADING_MARK.exec(line.text)?.[0]);
  const changes: ChangeSpec[] = marks.every((m) => m !== undefined)
    ? targets.map((line, i) => ({ from: line.from, to: line.from + (marks[i]?.length ?? 0) }))
    : targets.flatMap((line, i) =>
        marks[i] === undefined ? [{ from: line.from, insert: '## ' }] : [],
      );
  const set = state.changes(changes);
  dispatch(
    state.update({
      changes: set,
      // 行頭のカーソルも、入れた ## の後ろへ写す
      selection: state.selection.map(set, 1),
      scrollIntoView: true,
      userEvent: 'input',
    }),
  );
  return true;
};

/** 選んだ範囲がかかる行。範囲が次の行の頭で終わっていれば、その行は含めない */
function selectedLines(state: EditorState): Line[] {
  const numbers = new Set<number>();
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(lineEndBefore(state, range)).number;
    for (let n = state.doc.lineAt(range.from).number; n <= last; n++) numbers.add(n);
  }
  return [...numbers].sort((a, b) => a - b).map((n) => state.doc.line(n));
}

/**
 * 選んだ範囲の終わり。次の行の頭で終わっていれば（トリプルクリックや Shift+Down で行を選んだとき）、
 * 閉じる記号が次の行の頭に入らないよう、前の行の終わりにする
 */
export const lineEndBefore = (state: EditorState, { from, to }: SelectionRange) =>
  to > from && state.doc.lineAt(to).from === to ? to - 1 : to;

/** 書式の操作。key は CodeMirror のキーの書き方 */
export interface FormatCommand {
  key: string;
  run: StateCommand;
}

/** 書式の操作の表。名前は文言（BodyEditor の format）のキーと同じ。キーボードのショートカットと選択ツールバーのボタンが同じ処理を使う */
export const formats = {
  bold: { key: 'Mod-b', run: toggleInlineMark('bold') },
  italic: { key: 'Mod-i', run: toggleInlineMark('italic') },
  link: { key: 'Mod-k', run: insertLink },
  code: { key: 'Mod-e', run: toggleInlineMark('code') },
  heading: { key: 'Mod-Alt-2', run: toggleHeading },
} satisfies Record<string, FormatCommand>;

const macSymbols: Record<string, string> = { Mod: '⌘', Alt: '⌥', Shift: '⇧' };

/** CodeMirror のキーの書き方（Mod-Alt-2）を、画面に出す書き方（text）と aria-keyshortcuts の書き方（aria）にする */
export function shortcutLabel(key: string, mac: boolean): { text: string; aria: string } {
  const parts = key.split('-').map((part) => (part.length === 1 ? part.toUpperCase() : part));
  return {
    text: mac
      ? parts.map((part) => macSymbols[part] ?? part).join('')
      : parts.map((part) => (part === 'Mod' ? 'Ctrl' : part)).join('+'),
    aria: parts.map((part) => (part === 'Mod' ? (mac ? 'Meta' : 'Control') : part)).join('+'),
  };
}

/** 「挿入」と行頭の / で出す候補 */
export type InsertItem = {
  label: string;
  /** 候補の横に出す、入る記法の説明 */
  detail: string;
  /** 名前と説明のほかに絞り込みで当たる語（英語の名前、変換する前のかな） */
  aliases: readonly string[];
} & (
  | {
      /** 本文に Markdown を入れる */
      kind: 'markdown';
      /** 入れる Markdown。«» はカーソル、«…» は選んでおく文字 */
      text: string;
      /** 表やコードのような塊。前後の行に文字があれば空行を挟む */
      block: boolean;
    }
  | {
      /** ファイルを選ばせ、送り終えたらカーソルの場所に入れる（lib/pending-images.ts） */
      kind: 'attach';
    }
  | {
      /** 図のエディターを開き、描いた図をカーソルの場所に入れる（lib/diagram.ts） */
      kind: 'diagram';
    }
);

/**
 * 候補の表。補足と折りたたみは、公開するときに変換できる書き方（packages/markdown の container-block.ts）だけを使う
 */
export const insertItems = (t: Words<'BodyEditor'>): readonly InsertItem[] => [
  {
    label: t('items.heading'),
    detail: '## ',
    aliases: ['heading', 'みだし'],
    kind: 'markdown',
    text: '## «»',
    block: false,
  },
  {
    label: t('items.table.label'),
    detail: t('items.table.detail'),
    aliases: ['table', 'ひょう'],
    kind: 'markdown',
    text: t('items.table.text'),
    block: true,
  },
  {
    label: t('items.code'),
    detail: '```',
    aliases: ['code', 'こーど'],
    kind: 'markdown',
    text: '```\n«»\n```',
    block: true,
  },
  {
    label: t('items.message'),
    detail: ':::message',
    aliases: ['ほそく', 'めっせーじ', 'メッセージ'],
    kind: 'markdown',
    text: ':::message\n«»\n:::',
    block: true,
  },
  {
    label: t('items.details.label'),
    detail: ':::details',
    aliases: ['おりたたみ', 'アコーディオン', 'accordion'],
    kind: 'markdown',
    text: t('items.details.text'),
    block: true,
  },
  {
    label: t('items.attach.label'),
    detail: t('items.attach.detail'),
    aliases: ['attach', 'file', 'image', 'てんぷ'],
    kind: 'attach',
  },
  {
    label: t('items.diagram.label'),
    detail: t('items.diagram.detail'),
    aliases: ['diagram', 'drawing', 'draw.io', '図', 'ず', 'さくず', '作図'],
    kind: 'diagram',
  },
  {
    label: t('items.tried.label'),
    detail: t('items.tried.detail'),
    aliases: ['template', 'ひながた', '試してみた', 'tried'],
    kind: 'markdown',
    text: t('items.tried.text'),
    block: true,
  },
  {
    label: t('items.intro.label'),
    detail: t('items.intro.detail'),
    aliases: ['template', 'ひながた', 'にゅうもん', 'かいせつ', 'introduction'],
    kind: 'markdown',
    text: t('items.intro.text'),
    block: true,
  },
  {
    label: t('items.made.label'),
    detail: t('items.made.detail'),
    aliases: ['template', 'ひながた', 'つくったもの', '作ってみた', 'made'],
    kind: 'markdown',
    text: t('items.made.text'),
    block: true,
  },
  {
    label: t('items.stuck.label'),
    detail: t('items.stuck.detail'),
    aliases: ['template', 'ひながた', 'はまったこと', 'エラー', 'troubleshooting'],
    kind: 'markdown',
    text: t('items.stuck.text'),
    block: true,
  },
];

/** 全角の英数字を半角に、大文字を小文字にそろえる */
const normalize = (text: string) => text.normalize('NFKC').toLowerCase();

/** names のどれかに、挿入の候補を絞り込む文字 query を含むか */
export function includesQuery(names: readonly string[], query: string): boolean {
  const q = normalize(query);
  return names.some((name) => normalize(name).includes(q));
}

/** 名前・説明・別名のどれかに query を含む候補。表の順に並べる */
export const matchInsertItems = (query: string, t: Words<'BodyEditor'>): InsertItem[] =>
  insertItems(t).filter((item) => includesQuery([item.label, item.detail, ...item.aliases], query));

/** 行頭の / と、そのあとの絞り込みの文字（空白と / を含まない） */
const SLASH_LINE = /^\/([^\s/]*)$/;
/** / なしの絞り込みの文字 */
const QUERY_LINE = /^[^\s/]*$/;

/**
 * pos で挿入の候補を開くなら、候補で置き換える範囲（行頭から pos まで）と絞り込みの文字。開かないなら null。
 * 行が / と絞り込みの文字だけで、pos が行の終わりのときだけ開く（文の中・URL・パスの途中の / では開かない）。
 * explicit（「挿入」や Ctrl+Space で開いた）なら / がなくてもよい。コードの中では開かない（readTree で読んだ構文木で見分ける）
 */
export function insertTriggerAt(
  state: EditorState,
  pos: number,
  explicit: boolean,
  readTree: typeof treeUpTo,
): { from: number; to: number; query: string } | null {
  const line = state.doc.lineAt(pos);
  if (pos !== line.to) return null;
  const query =
    SLASH_LINE.exec(line.text)?.[1] ?? (explicit ? QUERY_LINE.exec(line.text)?.[0] : undefined);
  // 構文木を読むのは時間がかかるので、文字の形が合ったときだけにする
  if (query === undefined || insideCode(readTree(state, pos), pos)) return null;
  return { from: line.from, to: pos, query };
}

/**
 * 「挿入」を出す位置。本文にフォーカス（focused）があり、カーソルが空の行（コードの中を除く）にあるときだけ出す。出さないなら null
 */
export function insertButtonAt(state: EditorState, focused: boolean): number | null {
  const { main } = state.selection;
  const trigger = focused && main.empty ? insertTriggerAt(state, main.head, true, treeSoFar) : null;
  // 候補を開ける行のうち、/ も絞り込みの文字もない空の行だけ
  return trigger !== null && trigger.from === trigger.to ? trigger.from : null;
}

/**
 * 書式のツールバーを出す選択か。挿入の候補を入れたときに選んでおく文字（表の見出しなど）では出さない（そのまま打てば置き換わる）。
 * 文書の変更で選択が写っただけなら、出すかどうかを変えない
 */
export const toolbarShown = StateField.define<boolean>({
  create: (state) => !state.selection.main.empty,
  update: (shown, tr) => {
    if (tr.state.selection.main.empty) return false;
    return tr.selection === undefined ? shown : !tr.isUserEvent('input.complete');
  },
});

/** 本文で Alt+F10 を押したとき、書式のツールバーに移る（focus を呼ぶ）。ツールバーが出ていなければキーを通す */
export function focusToolbarCommand(focus: () => void): StateCommand {
  return ({ state }) => {
    if (!state.field(toolbarShown, false)) return false;
    focus();
    return true;
  };
}

/** 候補の Markdown から «» の印を除いた文字と、選んでおく範囲（文字の中の位置） */
function parseSnippet(snippet: string) {
  const anchor = snippet.indexOf('«');
  const head = snippet.indexOf('»') - 1;
  return { text: snippet.replace('«', '').replace('»', ''), anchor, head };
}

/**
 * from〜to を表やコードのような塊に置き換えるときに、前（before）と後ろ（after）に足す改行。
 * 塊は行の頭から行の終わりまでを占め、前後の行に文字があれば空行を挟む。同じ行の前後に文字があれば、改行して行を分けてから空行を挟む
 */
export function blockPadding(
  state: EditorState,
  from: number,
  to: number,
): { before: string; after: string } {
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  const filled = (n: number) =>
    n >= 1 && n <= state.doc.lines && state.doc.line(n).text.trim() !== '';
  const pad = (sameLine: string, neighbor: number) =>
    sameLine.trim() !== '' ? '\n\n' : filled(neighbor) ? '\n' : '';
  return {
    before: pad(state.sliceDoc(first.from, from), first.number - 1),
    after: pad(state.sliceDoc(to, last.to), last.number + 1),
  };
}

/** 表の後ろに足す改行。表のすぐ次の行は、空でも打ち始めると表の行になるので、間に空行を挟んだ行にカーソルを置く */
export const BELOW_TABLE = '\n\n';

/** 見出しの下の区切りの行（| --- | --- |、両端の | は省ける）。引用の中の表も含む */
const DELIMITER_ROW = /^[ \t>]*(?=[|:-])(?=.*\|)(?=.*-)[|: \t-]+$/m;
/** コードの囲みで終わる */
const ENDS_IN_FENCE = /\n[ \t>]*(?:`{3,}|~{3,})[ \t]*$/;

/** markdown のすぐ後ろで書き始めるときに、間に足す改行。表で終わらなければ空 */
export function belowTable(markdown: string): string {
  const paragraph = markdown.split(/\n[ \t>]*\n/).at(-1) ?? '';
  return DELIMITER_ROW.test(paragraph) && !ENDS_IN_FENCE.test(paragraph) ? BELOW_TABLE : '';
}

/**
 * item を from〜to（打った / と絞り込みの文字。「挿入」なら空）に入れる変更。
 * 添付と図は from〜to を消すだけで、中身はエディターが選ばせるか描かせて、送り終えたあとに入れる
 */
export function insertItemSpec(
  state: EditorState,
  item: InsertItem,
  from: number,
  to: number,
): TransactionSpec {
  if (item.kind !== 'markdown') return { changes: { from, to }, userEvent: 'input.complete' };
  const { text, anchor, head } = parseSnippet(item.text);
  const { before, after } = item.block ? blockPadding(state, from, to) : { before: '', after: '' };
  const start = from + before.length;
  return {
    changes: { from, to, insert: before + text + after },
    selection: { anchor: start + anchor, head: start + head },
    scrollIntoView: true,
    userEvent: 'input.complete',
  };
}

/**
 * 行頭の / と「挿入」（startCompletion）で開く候補。絞り込みはここでするので、エディターには並べ替えも絞り込みもさせない。
 * open は「添付」と「図」を選んだときに呼び、ファイルを選ぶ画面と図のエディターを開く
 */
export function insertCompletionSource(
  open: Record<'attach' | 'diagram', () => void>,
  t: Words<'BodyEditor'>,
): CompletionSource {
  return (context) => {
    const trigger = insertTriggerAt(context.state, context.pos, context.explicit, treeUpTo);
    const items = trigger === null ? [] : matchInsertItems(trigger.query, t);
    if (trigger === null || items.length === 0) return null;
    return {
      from: trigger.from,
      to: trigger.to,
      filter: false,
      options: items.map((item) => ({
        label: item.label,
        detail: item.detail,
        apply: (view, completion, from, to) => {
          view.dispatch({
            ...insertItemSpec(view.state, item, from, to),
            annotations: pickedCompletion.of(completion),
          });
          if (item.kind !== 'markdown') open[item.kind]();
        },
      })),
    };
  };
}
