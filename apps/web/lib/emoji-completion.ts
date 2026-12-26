import type { CompletionSource } from '@codemirror/autocomplete';
import type { EditorState } from '@codemirror/state';
import type { Locale } from 'next-intl';
import { type EmojiEntry, emojiNamed, loadEmoji, searchEmoji } from './emoji-table';
import { blockParser, MATH_BLOCK } from './markdown-syntax';
import { insideCode } from './note-completion';
import { type SyntaxTree, treeUpTo } from './syntax-tree';

/**
 * 書く画面の絵文字の補完。: のあとに名前を打つと候補を出し、選ぶと絵文字そのものを本文に入れる。
 * 本文に残るのはふつうの文字で、公開の変換は :tada: のような書き方を絵文字に変えない。
 * 変換で置き換えると、URL やコードの一部まで絵文字になりうるため
 */

/** 一度に出す候補の数 */
const LIMIT = 20;

/**
 * カーソルの前の : と名前。1 グループ目が名前、2 グループ目が閉じの :。英数字の名前は 2 文字から（:D や :p で出さない）。
 * 前が行の頭・空白・句読点・開き括弧・絵文字のとき。文字のすぐあとは「状態:完了」や 10:30 と見分けられないので読まない
 */
const OPEN_EMOJI =
  /(?<=^|[\s、。，．！？!?（「『【(]|\p{Extended_Pictographic}\uFE0F?|\p{Emoji_Modifier}|\u20E3)[:：]([a-z0-9_+-]{2,}|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー]+)([:：]?)$/iu;
/** 日本語のすぐあとでも、閉じの : まで打てば絵文字と分かる */
const CLOSED_EMOJI =
  /(?<=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー])[:：]([a-z0-9_+-]{2,})([:：])$/iu;

/** 絵文字を入れると、行き先や記述が変わってしまう構文（コードは insideCode が見る） */
const LITERAL = new Set([
  'URL',
  'Autolink',
  'LinkTitle',
  'LinkReference',
  'HTMLTag',
  'HTMLBlock',
  'Comment',
  'CommentBlock',
]);
/** 構文の木で、pos の直前が LITERAL の中か */
function insideLiteral(tree: SyntaxTree, pos: number): boolean {
  let node = tree.resolveInner(pos, -1);
  while (!LITERAL.has(node.name)) {
    if (node.parent === null) return false;
    node = node.parent;
  }
  return true;
}

/** 行の中のコードと数式の、開きか閉じの印。\$ は文字の $ */
const SPAN_MARK = /`+|(?<!\\)\$+/g;

/**
 * 行の at の位置が、行の中のコードか数式、または書きかけの記法の中か（$ の決まりは公開の変換の packages/markdown の math-text と同じ）。
 * 打つたびに走るので、行を前から 1 回だけ読み、かかる時間を行の長さに比例させる
 */
function insideSpan(line: string, at: number): boolean {
  const marks = [...line.matchAll(SPAN_MARK)].map((m) => ({ text: m[0], at: m.index }));
  // コードと数式を除いた、at までの文字
  let rest = '';
  let read = 0;
  for (let i = 0; i < marks.length; i++) {
    const open = marks[i];
    if (open === undefined || open.at >= at) break;
    const start = open.at + open.text.length;
    const single = open.text === '$';
    let j = i + 1;
    // $ 1 つの数式は次の $ で、コードと $$ の数式は同じ長さの印で閉じる
    while (j < marks.length && !closes(marks[j]?.text ?? '', open.text)) j++;
    const close = marks[j];
    if (
      close !== undefined &&
      (!single || isMath(line.slice(start, close.at), line[close.at + 1]))
    ) {
      const end = close.at + close.text.length;
      if (at < end) return true;
      rest += `${line.slice(read, open.at)} `;
      read = end;
      i = j;
    } else if (!single || /[^\s\d]/.test(line[start] ?? '')) {
      // 閉じていないコードか数式。$100 のような値段と、離れた $ は文字とみなす
      return true;
    }
  }
  rest += line.slice(read, at);
  return (
    rest.lastIndexOf('](') > rest.lastIndexOf(')') ||
    rest.lastIndexOf('[[') > rest.lastIndexOf(']') ||
    /<[a-z/!]/i.test(rest.slice(rest.lastIndexOf('>') + 1))
  );
}

/** 印 mark が、印 open で開いたコードか数式を閉じうるか */
const closes = (mark: string, open: string) =>
  open === '$' ? mark.startsWith('$') : mark === open;

/** $ と $ の間の文字 body が数式か。next は閉じの $ のすぐあとの文字 */
const isMath = (body: string, next: string | undefined) =>
  /^\S/.test(body) && /\S$/.test(body) && !/\d/.test(next ?? '');

/**
 * pos が数式のブロックか、数式があるためにエディターの構文が読み違えたコードブロックの中か。
 * エディターの構文は数式を読まないので、$$ があるときだけ、pos までを数式も読む構文で読み直す
 */
function insideMathOrCode(state: EditorState, pos: number): boolean {
  const text = state.sliceDoc(0, pos);
  if (!text.includes('$$')) return false;
  let node = blockParser.parse(text).resolveInner(pos, -1);
  while (![MATH_BLOCK, 'FencedCode', 'CodeBlock'].includes(node.name)) {
    if (node.parent === null) return false;
    node = node.parent;
  }
  return true;
}

/** カーソルの前で書きかけている絵文字の名前。from は : の位置、closed は閉じの : まで打ったか */
function triggerAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const match = OPEN_EMOJI.exec(before) ?? CLOSED_EMOJI.exec(before);
  if (match === null) return null;
  const from = line.from + match.index;
  const tree = treeUpTo(state, pos);
  if (
    insideSpan(line.text, match.index) ||
    [from + 1, pos].some((at) => insideCode(tree, at) || insideLiteral(tree, at)) ||
    insideMathOrCode(state, pos)
  ) {
    return null;
  }
  return { from, name: match[1] ?? '', closed: match[2] !== '' };
}

/** 絵文字の補完の口。表を読めなければ候補を出さず、次の入力で読み直す */
export function emojiCompletionSource(
  locale: Locale,
  load: typeof loadEmoji = loadEmoji,
): CompletionSource {
  let entries: EmojiEntry[] | null = null;
  return async (context) => {
    const trigger = triggerAt(context.state, context.pos);
    if (trigger === null) return null;
    try {
      entries ??= await load(locale);
    } catch {
      return null;
    }
    const found = trigger.closed
      ? emojiNamed(entries, trigger.name)
      : searchEmoji(entries, trigger.name, LIMIT);
    if (context.aborted || found.length === 0) return null;
    return {
      from: trigger.from,
      to: context.pos,
      options: found.map((e) => ({
        label: `${e.emoji} ${e.names[0]}`,
        detail: e.label,
        apply: e.emoji,
      })),
      filter: false,
    };
  };
}
