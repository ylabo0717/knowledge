import {
  bareUrlBeforeCjk,
  isPlainAsterisk,
  linkDestinationReader,
  WIKILINK_TITLE,
} from '@knowledge/contract';
import { tags } from '@lezer/highlight';
import {
  Autolink,
  type BlockContext,
  parser as commonmark,
  type DelimiterType,
  GFM,
  InlineContext,
  type Line,
  type MarkdownConfig,
} from '@lezer/markdown';
import {
  classifyCharacter,
  classifyPrecedingCharacter,
  isCjk,
  isCjkOrIvs,
  isNonCjkPunctuation,
  isSpaceOrPunctuation,
  isUnicodeWhitespace,
} from 'micromark-extension-cjk-friendly-util';

/**
 * 書く画面が原稿を読む Markdown の書き方。公開時の変換（packages/markdown）と同じく、GFM（表・取り消し線・タスクリスト）と
 * 囲み（:::message・:::details）を読む。囲みの中の見出しを最上位の見出しと取り違えないので、本文とプレビューの見出しの対応がずれない。
 * markdownLanguage は GFM に上付き・下付き・絵文字も足し、`~x~` を下付きと読むので使わない
 */

/** 開きの行（:::message・:::details タイトル）。名前は公開の変換（packages/markdown の container-block）と同じ */
const OPEN = /^(:{3,})(message|details)(?:[ \t]|$)/;
/** 閉じの行（::: だけ） */
const CLOSE = /^(:{3,})[ \t]*$/;

/** 行の印の前の空白が 3 つまでなら、印から行の終わりまで。4 つ以上（コード）なら null */
function marker(line: Line): string | null {
  return line.indent - line.baseIndent > 3 ? null : line.text.slice(line.pos);
}

/**
 * 囲み。開きの行から、開きと同じ数以上のコロンだけの閉じの行までを ContainerBlock にし、中を Markdown として読む。
 * 閉じの行は、囲みの中のコードブロックの中にあっても囲みを閉じる（公開の変換と同じ）。知らない名前（:::note など）は囲みにしない。
 *
 * 行の読み方は、その行の文字と、その行で調べる囲みのコロンの数だけで決め、ほかの行で何があったかを覚えない。lezer は編集のたびに
 * 前の読み取りのノードを使い回し、使い回した行では composite も parse も呼ばないので、覚えたことは途中から読み直すと抜け落ちる。
 * そのため ::: だけの行は、開いている囲みがなくても閉じの印にし、段落をそこで切る（引用・リストの段落の遅延の続きも断つ）。
 * 公開の変換は囲みの外の ::: を段落の文字にするので、囲みの外の ::: の近くに下線（--- か ===）があると、下線の見出しの数が
 * 公開の変換と違うことがある（既知の差）。::: のすぐ下の下線は見出しにならず（1 つ少ない）、引用・リストの中の ::: の次の行と
 * その下の下線は最上位の見出しになる（1 つ多い）
 */
const containerBlock: MarkdownConfig = {
  defineNodes: [
    {
      name: 'ContainerBlock',
      block: true,
      composite(_cx: BlockContext, line: Line, size: number) {
        const close = CLOSE.exec(marker(line) ?? '');
        return close === null || (close[1]?.length ?? 0) < size;
      },
    },
    { name: 'ContainerBlockMark', block: true },
  ],
  parseBlock: [
    {
      name: 'ContainerBlock',
      before: 'FencedCode',
      parse(cx, line) {
        const text = marker(line);
        const open = text === null ? null : OPEN.exec(text);
        if (open) {
          cx.startComposite('ContainerBlock', line.pos, open[1]?.length ?? 0);
          cx.addElement(
            cx.elt('ContainerBlockMark', cx.lineStart + line.pos, cx.lineStart + line.text.length),
          );
          line.moveBase(line.text.length);
          return null;
        }
        if (text !== null && CLOSE.test(text)) {
          cx.addElement(
            cx.elt('ContainerBlockMark', cx.lineStart + line.pos, cx.lineStart + line.text.length),
          );
          cx.nextLine();
          return true;
        }
        return false;
      },
      endLeaf(_cx, line) {
        const text = marker(line);
        return text !== null && (OPEN.test(text) || CLOSE.test(text));
      },
    },
  ],
};

const ASTERISK = 42;
const UNDERSCORE = 95;
const TILDE = 126;

/**
 * from〜to の印（**・_・~~）が、囲みを開けるか、閉じられるか。日本語の約物が端にある囲み（「**「重要」**です」）も読む決まりで、
 * 公開の変換が使う micromark-extension-cjk-friendly（とその取り消し線）と同じ。文字の分け方は同じ部品を使う。
 * 1 つの * のうち文字のままにするもの（「*.logと*.tmp」）は、公開の変換と同じく契約の isPlainAsterisk で決める
 */
function flanking(cx: InlineContext, from: number, to: number, emphasis: boolean) {
  // 印の前の 2 文字と、後ろの 1 文字。サロゲートペアは 1 文字に数える
  const preceding = [...cx.slice(Math.max(cx.offset, from - 4), from)];
  const [twoBefore = null, before = null] = [preceding.at(-2), preceding.at(-1)].map(
    (char) => char?.codePointAt(0) ?? null,
  );
  const after = cx.slice(to, to + 2).codePointAt(0) ?? null;
  const kindBefore = classifyPrecedingCharacter(classifyCharacter(before), () => twoBefore, before);
  const kindAfter = classifyCharacter(after);
  const isMark = (code: number | null) => emphasis && (code === ASTERISK || code === UNDERSCORE);
  const endsBefore =
    isNonCjkPunctuation(kindBefore) || isUnicodeWhitespace(kindBefore) || isMark(before);
  const endsAfter =
    isNonCjkPunctuation(kindAfter) || isUnicodeWhitespace(kindAfter) || isMark(after);
  const open =
    !endsAfter ||
    (isNonCjkPunctuation(kindAfter) && (endsBefore || isCjkOrIvs(kindBefore))) ||
    (emphasis && after === TILDE);
  const close =
    !endsBefore ||
    (isNonCjkPunctuation(kindBefore) && (endsAfter || isCjk(kindAfter))) ||
    (emphasis && before === TILDE);
  const [charBefore, charAfter] = [before, after].map((code) =>
    code === null ? '' : String.fromCodePoint(code),
  ) as [string, string];
  const lone = to - from === 1 && cx.char(from) === ASTERISK;
  return {
    open: open && !(lone && isPlainAsterisk(charAfter, charBefore)),
    close: close && !(lone && isPlainAsterisk(charBefore, charAfter)),
    kindBefore,
    kindAfter,
  };
}

const STRIKETHROUGH: DelimiterType = { resolve: 'Strikethrough', mark: 'StrikethroughMark' };

/** 強調と取り消し線。名前の同じ組み込みの読み方を置き換える */
const cjkEmphasis: MarkdownConfig = {
  parseInline: [
    {
      name: 'Emphasis',
      parse(cx, next, from) {
        if (next !== ASTERISK && next !== UNDERSCORE) return -1;
        let to = from + 1;
        while (cx.char(to) === next) to++;
        const { open, close, kindBefore, kindAfter } = flanking(cx, from, to, true);
        // _ は、語の途中（snake_case）では囲みにしない
        return next === ASTERISK
          ? cx.addDelimiter(InlineContext.emphasisAsterisk, from, to, open, close)
          : cx.addDelimiter(
              InlineContext.emphasisUnderscore,
              from,
              to,
              open && (isSpaceOrPunctuation(kindBefore) || !close),
              close && (isSpaceOrPunctuation(kindAfter) || !open),
            );
      },
    },
    {
      name: 'Strikethrough',
      parse(cx, next, from) {
        if (next !== TILDE) return -1;
        let to = from + 1;
        while (cx.char(to) === TILDE) to++;
        // 取り消し線は ~~ だけ。1 つと 3 つ以上の並びは、まとめて文字のままにする
        if (to - from !== 2) return to;
        const { open, close } = flanking(cx, from, to, false);
        return cx.addDelimiter(STRIKETHROUGH, from, to, open, close);
      },
    },
  ],
};

/** http(s):// と www. の前に置けない文字（公開の変換の bare-url.ts と同じ） */
const NOT_BEFORE_URL = { h: /[A-Za-z]/, w: /[^\s(*_[\]~\P{ASCII}]|[\p{L}\p{N}]/u };
const gfmAutolink = Autolink.parseInline?.find(({ name }) => name === 'Autolink');

/** 文字のまま書いた URL。すぐ後ろに日本語が続けば、その手前で終わらせる。ほかは GFM の自動リンクのまま */
const bareUrl: MarkdownConfig = {
  parseInline: [
    {
      name: 'Autolink',
      parse(cx, next, from) {
        const start = String.fromCharCode(next).toLowerCase();
        if (start === 'h' || start === 'w') {
          const before = from === cx.offset ? '' : cx.slice(from - 1, from);
          const text = cx.slice(from, cx.end);
          let url = NOT_BEFORE_URL[start].test(before) ? undefined : bareUrlBeforeCjk(text);
          // リンクの文字の中なら、リンクの文字の終わりまで
          if (url !== undefined && cx.hasOpenLink) {
            url = bareUrlBeforeCjk(text.slice(0, text.search(/[[\]]|$/)));
          }
          if (url !== undefined) return cx.addElement(cx.elt('URL', from, from + url.length));
        }
        return gfmAutolink?.parse(cx, next, from) ?? -1;
      },
    },
  ],
};

/** [[題]] の節の名前 */
export const WIKI_LINK = 'WikiLink';
const WIKI_LINK_TEXT = new RegExp(String.raw`\[\[${WIKILINK_TITLE}\]\]`, 'y');
const OPEN_BRACKET = 91;
const OPEN_PAREN = 40;
const EXCLAMATION = 33;

/** from から始まる [[題]] の終わり。公開の変換と同じく、空白だけの題と、行き先の付いた [[文字]](URL) は読まない。なければ null */
function wikiLinkEnd(cx: InlineContext, from: number): number | null {
  WIKI_LINK_TEXT.lastIndex = from - cx.offset;
  const found = WIKI_LINK_TEXT.exec(cx.text)?.[0];
  if (found === undefined || found.slice(2, -2).trim() === '') return null;
  const end = from + found.length;
  if (cx.char(end) !== OPEN_PAREN) return end;
  const read = linkDestinationReader();
  for (let at = end + 1; ; at++) {
    const isDestination = read(at < cx.end ? cx.slice(at, at + 1) : '');
    if (isDestination !== undefined) return isDestination ? null : end;
  }
}

/** [[題]]。題の中の記号（[[__init__ の説明]]）を、強調などの記法と読まない。![[題]] の ! は文字のまま */
const wikiLink: MarkdownConfig = {
  defineNodes: [{ name: WIKI_LINK, style: tags.link }],
  parseInline: [
    {
      name: WIKI_LINK,
      before: 'Link',
      parse(cx, next, at) {
        const from = next === EXCLAMATION ? at + 1 : at;
        if (next !== EXCLAMATION && next !== OPEN_BRACKET) return -1;
        if (cx.char(from) !== OPEN_BRACKET || cx.char(from + 1) !== OPEN_BRACKET) return -1;
        const end = wikiLinkEnd(cx, from);
        return end === null ? -1 : cx.addElement(cx.elt(WIKI_LINK, from, end));
      },
    },
  ],
};

export const noteSyntax = [GFM, containerBlock, wikiLink, cjkEmphasis, bareUrl];

/** エディターの外で、本文の全体を読むとき（公開の確認など）に使う */
export const bodyParser = commonmark.configure(noteSyntax);

/** lezer の組み込みのコードブロックと同じく、行が入っている引用・リストの深さを読む（型に出ていない） */
type DepthLine = Line & { depth: number };

/** 数式のブロックの節の名前 */
export const MATH_BLOCK = 'MathBlock';
/** 数式のブロックの開きの行（$$ だけか、説明の文字を添えたもの）と、閉じの行 */
const MATH_OPEN = /^(\$\$+)[^$]*$/;
const MATH_CLOSE = /^(\$\$+)[ \t]*$/;

/**
 * 数式のブロック（公開の変換の remark-math と同じ）。開きと同じ数以上の $ だけの行で閉じる。
 * 閉じていなければ、入っている引用・リストか文書の終わりまで続く
 */
const mathBlock: MarkdownConfig = {
  defineNodes: [{ name: MATH_BLOCK, block: true }],
  parseBlock: [
    {
      name: MATH_BLOCK,
      before: 'FencedCode',
      parse(cx, line) {
        const size = MATH_OPEN.exec(marker(line) ?? '')?.[1]?.length;
        if (size === undefined) return false;
        const from = cx.lineStart + line.pos;
        // 引用・リストの外に出た行は、含まれる深さが浅くなる
        while (cx.nextLine() && (line as DepthLine).depth >= cx.depth) {
          if ((MATH_CLOSE.exec(marker(line) ?? '')?.[1]?.length ?? 0) >= size) {
            cx.nextLine();
            break;
          }
        }
        cx.addElement(cx.elt(MATH_BLOCK, from, cx.prevLineEnd()));
        return true;
      },
      endLeaf: (_cx, line) => MATH_OPEN.test(marker(line) ?? ''),
    },
  ],
};

/**
 * 数式のブロックがある原稿で、どの塊の中かを確かめるときだけ使う読み方。書く画面の構文（noteSyntax）に数式を足すと、見出しの対応など
 * ほかの機能の読み方まで変わるので分ける。塊だけを読み、行の中の記法は読まない
 */
export const blockParser = commonmark.configure([
  containerBlock,
  mathBlock,
  {
    remove: [
      'Escape',
      'Entity',
      'InlineCode',
      'HTMLTag',
      'Emphasis',
      'HardBreak',
      'Link',
      'Image',
      'LinkEnd',
    ],
  },
]);
