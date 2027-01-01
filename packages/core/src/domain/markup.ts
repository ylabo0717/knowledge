/**
 * Markdown の原文を、読み解かずに形だけで見分ける。検索の結果の抜粋と、題のない下書きの仮見出しで、
 * 画面に出ないところと記法の記号を外すのに使う（公開した本文の変換は packages/markdown）。
 * このパッケージは外部の製品（DB、検索、ストレージ、認証など）を一切 import しない。
 */

/** 本文（Markdown の原文）の中の範囲。start から end の手前まで（UTF-16 の添字） */
export interface BodyRange {
  start: number;
  end: number;
}

/** at を含む行の範囲 */
export function lineAround(body: string, at: number): BodyRange {
  const start = at === 0 ? 0 : body.lastIndexOf('\n', at - 1) + 1;
  const end = body.indexOf('\n', at);
  return { start, end: end < 0 ? body.length : end };
}

/** ``` か ~~~ で囲んだコードのブロック */
interface CodeBlock extends BodyRange {
  /** 囲む印の行を除いた、中身の範囲。前後の改行を含む */
  inside: BodyRange;
  /** ブロックを囲む引用の深さ（印の行の > の数） */
  quotes: number;
}

/**
 * ``` か ~~~ で囲んだコードのブロックの印の行。引用とリストの項目の中（行の頭の >、-・*・+・1. のような印と字下げ）も含める。
 * 1 つ目の組は印の前（行の頭から）、2 つ目は印、3 つ目は印の後ろ
 */
const FENCE = /^((?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*)(`{3,}|~{3,})(.*)$/gm;

/** 閉じる印の前に置けるもの。字下げと引用の > だけで、リストの印は置けない。> の数（引用の深さ）は開いた印と同じ */
const CLOSING_INDENT = /^[ \t>]*$/;

/**
 * 本文の、``` か ~~~ で囲んだコードのブロック（先頭からの順）。閉じる印は、開いた印と同じ文字で同じ長さ以上の、前に字下げと
 * 開いた印と同じ数の > だけ、後ろに何もない行。閉じていなければ本文の終わりまで。` で開く印は、後ろに ` を含まない
 */
function codeBlocks(body: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  let open: { start: number; inside: number; mark: string; quotes: number } | null = null;
  const quotesOf = (indent: string) => indent.split('>').length - 1;
  for (const m of body.matchAll(FENCE)) {
    const [line, indent = '', mark = '', rest = ''] = m;
    const end = m.index + line.length;
    if (open === null) {
      if (!(mark.startsWith('`') && rest.includes('`'))) {
        open = { start: m.index, inside: end, mark, quotes: quotesOf(indent) };
      }
    } else if (
      CLOSING_INDENT.test(indent) &&
      quotesOf(indent) === open.quotes &&
      mark[0] === open.mark[0] &&
      mark.length >= open.mark.length &&
      rest.trim() === ''
    ) {
      blocks.push({
        start: open.start,
        end,
        inside: { start: open.inside, end: m.index },
        quotes: open.quotes,
      });
      open = null;
    }
  }
  if (open !== null) {
    const end = body.length;
    blocks.push({
      start: open.start,
      end,
      inside: { start: open.inside, end },
      quotes: open.quotes,
    });
  }
  return blocks;
}

/** 空の行。コードの印（`）はこれをまたいで閉じない */
const BLANK_LINE = /\n[ \t]*\n/;

/**
 * コードの印（` の並び）ごとに、同じ長さで閉じる印。コードのブロックの中の印は数えない。
 * 段落（空の行かコードのブロックで区切る）をまたいでは閉じない。開いた印の start から、閉じる印の end（なければ undefined）を引く
 */
function codeSpanEnds(body: string, blocks: readonly BodyRange[]): Map<number, number | undefined> {
  const runs: { start: number; end: number; paragraph: number }[] = [];
  let paragraph = 0;
  let block = 0;
  let last = 0;
  for (const m of body.matchAll(/`+/g)) {
    while ((blocks[block]?.end ?? Number.POSITIVE_INFINITY) <= m.index) {
      paragraph++;
      block++;
    }
    if ((blocks[block]?.start ?? Number.POSITIVE_INFINITY) <= m.index) continue;
    if (BLANK_LINE.test(body.slice(last, m.index))) paragraph++;
    last = m.index + m[0].length;
    runs.push({ start: m.index, end: last, paragraph });
  }
  // 後ろから見て、同じ段落の同じ長さの次の印を覚えておく
  const ends = new Map<number, number | undefined>();
  let nextByLength = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i];
    if (run === undefined) continue;
    if (runs[i + 1]?.paragraph !== run.paragraph) nextByLength = new Map();
    const length = run.end - run.start;
    ends.set(run.start, nextByLength.get(length));
    nextByLength.set(length, run.end);
  }
  return ends;
}

/**
 * 1 行の文から、@ と書いても人を呼ばないところ（コード・コメント・[[題]]・リンクと画像・URL）を空白に替えたもの。
 * 変換した HTML を読む通知と違い、変換せずに見分けるので、行をまたぐ書き方は追わない
 */
export const mentionText = (line: string) =>
  withoutCodeSpans(line)
    .replace(/<!--(?:(?!-->).)*(?:-->)?/g, ' ')
    .replace(/\[\[[^[\]]*\]\]/g, ' ')
    .replace(/\[[^[\]]*\]\([^()]*(?:\([^()]*\)[^()]*)*\)/g, ' ')
    .replace(/https?:\/\/[^\s<>]+/gi, ' ');

/** 1 行の文から、コードの印（`）で囲んだところを空白に替えたもの */
function withoutCodeSpans(line: string): string {
  let text = '';
  let at = 0;
  for (const [start, end] of [...codeSpanEnds(line, [])].sort(([a], [b]) => a - b)) {
    if (end === undefined || start < at) continue;
    text += `${line.slice(at, start)} `;
    at = end;
  }
  return text + line.slice(at);
}

/**
 * 画面に出ない書き方の始まり。コードの印（`）、HTML のコメント、リンクと画像の行き先（`](`）、参照の定義の行（`[名前]: URL`）
 */
const MARKUP = /`+|<!--|\]\(|^ {0,3}\[[^\]\n]+\]:[^\n]*/gm;

/** リンクと画像の行き先と題（`](...)`）。行き先は空白を含まず、括弧は 1 段まで */
const LINK_DESTINATION =
  /\]\((?:<[^<>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\)/y;

/** 行の頭（字下げは 3 つまで）で始まる HTML のコメント。閉じていなければ本文の終わりまで画面に出ない */
const LINE_START_COMMENT = /(?:^|\n) {0,3}$/;

/** 本文全体を読んで見分けた、コードと画面に出ないところ（どれも先頭からの順） */
export interface Markup {
  blocks: readonly CodeBlock[];
  /** ` で囲んだところ。mark は囲む印の長さ */
  spans: readonly (BodyRange & { mark: number })[];
  /**
   * 読む画面に文字として出ないところ（重ならない）。リンクと画像の行き先と題（`](...)`）、参照の定義の行（`[名前]: URL`）、
   * HTML のコメント。コード（``` や ~~~ で囲んだブロックと ` で囲んだところ）の中は書いたまま画面に出るので含めない。
   * 原文を読み解かずに形だけで見分ける（字下げだけで書いたコードのブロックは見分けない）
   */
  hidden: BodyRange[];
  /** hidden のうちリンクと画像の行き先と、対になる `[`（画像なら `![`） */
  openings: BodyRange[];
}

/**
 * 本文全体の Markup。本文の一部だけを読むと、コメントやコードの途中から始まるときに見分けを誤るので、
 * 一部の記号を外すとき（plainRange）も、本文全体から作ったものを渡す。
 * blocks は本文のコードのブロック。本文を先頭から 1 度たどるだけで、同じところを何度も読み直さない
 */
export function markupOf(body: string, blocks: readonly CodeBlock[] = codeBlocks(body)): Markup {
  const spanEnds = codeSpanEnds(body, blocks);
  const spans: (BodyRange & { mark: number })[] = [];
  const hidden: BodyRange[] = [];
  const destinations: number[] = [];
  const markup = new RegExp(MARKUP);
  let block = 0;
  // 閉じる --> がもうないと分かったら、次の <!-- からは探さない
  let commentsClosable = true;
  for (let m = markup.exec(body); m !== null; m = markup.exec(body)) {
    const start = m.index;
    const [found] = m;
    while ((blocks[block]?.end ?? Number.POSITIVE_INFINITY) <= start) block++;
    const inBlock = blocks[block];
    if (inBlock !== undefined && inBlock.start <= start) {
      markup.lastIndex = inBlock.end;
      continue;
    }
    if (found.startsWith('`')) {
      // 閉じる印があればコードなので、その後ろから探す。なければ ` は文字として出る
      const end = spanEnds.get(start);
      if (end !== undefined) spans.push({ start, end, mark: found.length });
      markup.lastIndex = end ?? start + found.length;
    } else if (found === '<!--') {
      const close = commentsClosable ? body.indexOf('-->', start + 4) : -1;
      if (close >= 0) {
        hidden.push({ start, end: close + 3 });
        markup.lastIndex = close + 3;
        continue;
      }
      commentsClosable = false;
      if (LINE_START_COMMENT.test(body.slice(Math.max(0, start - 4), start))) {
        hidden.push({ start, end: body.length });
        break;
      }
      markup.lastIndex = start + 4;
    } else if (found === '](') {
      LINK_DESTINATION.lastIndex = start;
      const destination = LINK_DESTINATION.exec(body);
      if (destination === null) continue;
      hidden.push({ start, end: start + destination[0].length });
      destinations.push(start);
      markup.lastIndex = start + destination[0].length;
    } else {
      hidden.push({ start, end: start + found.length });
    }
  }
  return { blocks, spans, hidden, openings: linkOpenings(body, destinations) };
}

/** 行の頭の引用・見出し・リスト・タスクの記号。番号のリストの番号は、画面にも出るので残す */
const LINE_MARKERS = /^[ \t]*(?:>[ \t]?|#{1,6}(?:[ \t]+|$)|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?)+/gm;
/** 記号だけの行（区切り線、表の見出しの下の線、見出しにする下線）と、メッセージとアコーディオンの印（:::message・:::details・:::） */
const MARK_LINES =
  /^[ \t]*(?:(?:[-*_=|:][ \t]*){3,}$|:{3,}[ \t]*(?:message(?:[ \t]+alert)?|details)(?=[ \t]|$))/gm;
/** 表の行 */
const TABLE_ROW = /^[ \t]*\|.*$/gm;
/**
 * ノートの題のリンク [[題]]。題には、対になった角かっこの組（[[第1回 [社内] 勉強会]]）も入る。
 * 契約の WIKILINK_TITLE と同じ形。中核は契約を読み込まないので写している（apps/api の copied-rules.test.ts で突き合わせる）
 */
export const WIKILINK =
  /\[\[(?!\^)(?:\\[^[\]\n]|[^[\]\\\n]|\[(?!\^)(?:\\[^[\]\n]|[^[\]\\\n])*\])+\]\]/g;
/** 行の中の記号。脚注の番号、逃がしの \ と逃がした記号、強調と取り消し線の印の並び、改行（強調は行をまたいで閉じないものとして読む） */
const INLINE_MARKS = /\[\^[^\]\s]{1,100}\]:?|\\[!-/:-@[-`{-~]|\*+|~~|\n/g;
/** 閉じるのを待つ強調の印の数の上限。印が大量に並んでも、手間を本文の長さに比例させる */
const OPEN_MARKS_MAX = 20;
/** リンクの文字の始まり（[）を、行き先の前に探す長さ */
const LINK_TEXT_MAX = 300;
/** 行の頭の記号を見分けるために、読み始めより前に行の頭を探す長さ。長い 1 行の途中から読むたびに、行全体を読み直さないようにする */
const LINE_START_REACH_MAX = 1_000;

/**
 * リンクと画像の行き先（`](`）の位置 destinations（先頭からの順）ごとに、対になる `[`（画像なら `![`）の範囲。見つからない行き先の分は含めない。
 * 本文を 1 度たどるだけで、行き先ごとに前を読み直さない
 */
function linkOpenings(text: string, destinations: readonly number[]): BodyRange[] {
  const openings: BodyRange[] = [];
  /** 同じ行の、まだ閉じていない [ の位置 */
  let open: number[] = [];
  let i = 0;
  for (const at of destinations) {
    for (; i < at; i++) {
      if (text[i] === '[') open.push(i);
      else if (text[i] === ']') open.pop();
      else if (text[i] === '\n') open = [];
    }
    const start = open.at(-1);
    if (start === undefined || start < at - LINK_TEXT_MAX) continue;
    openings.push({ start: text[start - 1] === '!' ? start - 1 : start, end: start + 1 });
  }
  return openings;
}

/**
 * 内側が inside、外側が outside の 1 つの * が、ファイル名（*.log）・正規表現（.*）・注の番号（*1）などで、囲みにならない所か。
 * 契約の isPlainAsterisk と同じ決まり。中核は契約を読み込まないので写している（apps/api の copied-rules.test.ts で突き合わせる）
 */
export const isPlainAsterisk = (inside: string, outside: string) =>
  /(?![*_~])[\p{P}\p{S}]/u.test(inside) &&
  /[^\s\p{P}\p{S}]/u.test(outside) &&
  (/\p{ASCII}/u.test(inside) || /\p{N}/u.test(outside));

/** 強調と取り消し線の、対になった印。前が空白でなければ閉じ、後ろが空白でなければ開く（1 つの * は isPlainAsterisk の所を除く） */
function pairedMarks(text: string, marks: readonly BodyRange[]): BodyRange[] {
  const pairs: BodyRange[] = [];
  let open: BodyRange[] = [];
  /** 印の前後の 1 文字（端では空）。サロゲートペア（絵文字など）は 1 文字に数える */
  const around = ({ start, end }: BodyRange) => [
    [...text.slice(Math.max(start - 2, 0), start)].at(-1) ?? '',
    [...text.slice(end, end + 2)][0] ?? '',
  ];
  const spaceAt = (index: number) => /^\s?$/.test(text[index] ?? '');
  for (const mark of marks) {
    const value = text.slice(mark.start, mark.end);
    if (value === '\n') {
      open = [];
      continue;
    }
    const [before = '', after = ''] = value === '*' ? around(mark) : [];
    const at =
      spaceAt(mark.start - 1) || isPlainAsterisk(before, after)
        ? -1
        : open.findLastIndex((m) => text.slice(m.start, m.end) === value);
    const opening = open[at];
    if (opening !== undefined) {
      pairs.push(opening, mark);
      open = open.slice(0, at);
    } else if (!spaceAt(mark.end) && !isPlainAsterisk(after, before)) {
      open = [...open, mark].slice(-OPEN_MARKS_MAX);
    }
  }
  return pairs;
}

/**
 * 本文を starts（先頭の 0 から順）で区切ったところごとの Markup。plainRange は渡した記号をすべて調べるので、
 * 本文を残らず区切って読むときは、区切りごとに分けたものを渡す（区切りの数と記号の数を掛けた手間になるのを防ぐ）
 */
export function markupBetween(markup: Markup, starts: readonly number[]): Markup[] {
  const split = <T extends BodyRange>(items: readonly T[]): T[][] => {
    const parts: T[][] = starts.map(() => []);
    for (const item of items) {
      // item の始まりを含む区切りを二分探索で見つけ、またいでいる区切りのすべてに入れる
      let at = 0;
      for (let end = starts.length; at + 1 < end; ) {
        const middle = (at + end) >> 1;
        if ((starts[middle] ?? 0) <= item.start) at = middle;
        else end = middle;
      }
      do parts[at]?.push(item);
      while ((starts[++at] ?? Number.POSITIVE_INFINITY) < item.end);
    }
    return parts;
  };
  const blocks = split(markup.blocks);
  const spans = split(markup.spans);
  const hidden = split(markup.hidden);
  const openings = split(markup.openings);
  return starts.map((_, i) => ({
    blocks: blocks[i] ?? [],
    spans: spans[i] ?? [],
    hidden: hidden[i] ?? [],
    openings: openings[i] ?? [],
  }));
}

/** a と b が重なるか */
const overlaps = (a: BodyRange, b: BodyRange) => a.start < b.end && b.start < a.end;

/** 本文の range の中の、記法の記号と画面に出ないところ（先頭からの順。重なることも、range からはみ出すこともある） */
function markRanges(body: string, range: BodyRange, markup: Markup): BodyRange[] {
  const blocks = markup.blocks.filter((block) => overlaps(block, range));
  const spans = markup.spans.filter((span) => overlaps(span, range));
  const hidden = markup.hidden.filter((h) => overlaps(h, range));
  // リンクの文字だけが range に入り、行き先が後ろに外れることもあるので、[ は行き先と別に選ぶ
  const openings = markup.openings.filter((opening) => overlaps(opening, range));
  const ranges: BodyRange[] = [...hidden, ...openings];
  // 正規表現の ^ は読み始めも行の頭とみなすので、行の頭の記号は、range が行の途中から始まっても行の頭から読んで見分ける。
  // 行の頭が LINE_START_REACH_MAX より前なら、そこの記号は range まで続かないとみなし、次の行から見分ける
  const lines = body
    .slice(Math.max(0, range.start - LINE_START_REACH_MAX - 1), range.start)
    .split(/[\n\r]/);
  const [restOfLine = ''] = body.slice(range.start, range.end).match(/^[^\n\r]*[\n\r]?/) ?? [];
  const lineStart =
    lines.length > 1 || range.start <= LINE_START_REACH_MAX
      ? range.start - (lines.at(-1) ?? '').length
      : range.start + restOfLine.length;
  // コードの中は書いたまま画面に出るので、囲む印と、ブロックを囲む引用の印だけを外す
  for (const { start, end, inside, quotes } of blocks) {
    ranges.push({ start, end: inside.start }, { start: inside.end, end });
    if (quotes === 0) continue;
    const from = Math.max(inside.start, lineStart);
    const quoteMarks = new RegExp(`^(?:[ \\t]*>[ \\t]?){1,${quotes}}`, 'gm');
    for (const m of body.slice(from, Math.min(inside.end, range.end)).matchAll(quoteMarks)) {
      ranges.push({ start: from + m.index, end: from + m.index + m[0].length });
    }
  }
  const skipped = [...blocks, ...spans, ...hidden].toSorted((a, b) => a.start - b.start);
  /** 正規表現に合うところのうち、コードと画面に出ないところの外にあるもの */
  const outside = (pattern: RegExp, from = range.start): BodyRange[] => {
    const found: BodyRange[] = [];
    let next = 0;
    let skipEnd = 0;
    for (const m of body.slice(from, range.end).matchAll(pattern)) {
      const start = from + m.index;
      while ((skipped[next]?.start ?? Number.POSITIVE_INFINITY) <= start) {
        skipEnd = Math.max(skipEnd, skipped[next]?.end ?? 0);
        next++;
      }
      if (start >= skipEnd && m[0] !== '') found.push({ start, end: start + m[0].length });
    }
    return found;
  };
  // 記号の数だけ引数を渡す push(...) は、記号がとても多い本文で落ちるので、1 つずつ足す
  const add = (more: readonly BodyRange[]) => {
    for (const range of more) ranges.push(range);
  };
  add(outside(LINE_MARKERS, lineStart));
  add(outside(MARK_LINES, lineStart));
  const wikiLinks = outside(WIKILINK);
  for (const { start, end } of wikiLinks) {
    ranges.push({ start, end: start + 2 }, { start: end - 2, end });
  }
  /** 先頭からの順の並びのうち、[[題]] の中で始まるものを除く。題の中の記号（[[**重要** 手順]]）は、題の文字として画面に出る */
  const outsideTitles = <T extends BodyRange>(marks: readonly T[]): T[] => {
    let next = 0;
    return marks.filter(({ start }) => {
      while ((wikiLinks[next]?.end ?? Number.POSITIVE_INFINITY) <= start) next++;
      return (wikiLinks[next]?.start ?? Number.POSITIVE_INFINITY) > start;
    });
  };
  for (const { start, end, mark } of outsideTitles(spans)) {
    ranges.push({ start, end: start + mark }, { start: end - mark, end });
  }
  for (const row of outside(TABLE_ROW)) {
    for (let i = row.start; i < row.end; i++) {
      if (body[i] === '|' && body[i - 1] !== '\\') ranges.push({ start: i, end: i + 1 });
    }
  }
  const inline = outside(INLINE_MARKS);
  const isPaired = ({ start }: BodyRange) => /[*~\n]/.test(body[start] ?? '');
  for (const { start, end } of inline.filter((mark) => !isPaired(mark))) {
    // 逃がした記号は画面に出るので、\ だけを外す
    ranges.push({ start, end: body[start] === '\\' ? start + 1 : end });
  }
  add(pairedMarks(body, outsideTitles(inline.filter(isPaired))));
  return ranges.toSorted((a, b) => a.start - b.start);
}

/** 記号を外した文字と、その中での at の位置 */
export interface PlainText {
  text: string;
  at: number;
}

/**
 * 本文の range の、記法の記号と画面に出ないところを外した文字。読む画面に近い文字になる（形だけで見分けるので、同じとは限らない）。
 * 表の縦の線は空白にする。keep（語が一致したところ）に重なる記号は、外すと一致が消えるので残す。markup は本文全体のもの（markupOf）
 */
export function plainRange(
  body: string,
  range: BodyRange,
  at: number,
  keep: readonly BodyRange[],
  markup: Markup,
): PlainText {
  let text = '';
  let from = range.start;
  let plainAt: number | null = null;
  const copyTo = (to: number) => {
    const end = Math.min(to, range.end);
    if (end <= from) return;
    if (plainAt === null && at < end) plainAt = text.length + Math.max(0, at - from);
    text += body.slice(from, end);
    from = end;
  };
  for (const mark of markRanges(body, range, markup)) {
    if (mark.end <= from || keep.some((k) => overlaps(k, mark))) continue;
    copyTo(mark.start);
    if (body[mark.start] === '|') text += ' ';
    from = Math.max(from, mark.end);
  }
  copyTo(range.end);
  return { text, at: plainAt ?? text.length };
}

/** 1 行の文字から、記法の記号と画面に出ないところを外す。1 行はコードのブロックの外のものなので、``` で始まっても文字として残す */
export const plainLine = (line: string): string =>
  plainRange(line, { start: 0, end: line.length }, 0, [], markupOf(line, [])).text;
