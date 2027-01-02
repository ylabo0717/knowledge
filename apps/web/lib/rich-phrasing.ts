import { BARE_URL_BREAK, MENTION_REF, NOTE_NUMBER_REF, WIKILINK_TITLE } from '@knowledge/contract';
import type { Heading, Link, Paragraph, Parent, PhrasingContent, TableCell, Text } from 'mdast';

/**
 * 貼り付けた書式つきの文章の、段落・見出し・表のセルの中を、書いたとおりに公開される Markdown の木に直す（lib/rich-markdown.ts が使う）。
 * 強調の記号は、日本語の文の中でも強調と読まれる場所に置き（settleLines）、記法に見える文字は逃がす（escapeLine）
 */

/** 文字を並べる塊 */
export type Line = Paragraph | Heading | TableCell;
/** 記号（** など）で囲む書式 */
export type Emphasized = Extract<PhrasingContent, { type: 'strong' | 'emphasis' | 'delete' }>;
type Format = Emphasized['type'];

const isEmphasized = (node: PhrasingContent): node is Emphasized =>
  node.type === 'strong' || node.type === 'emphasis' || node.type === 'delete';

/** URL の中の、自動のリンクと読まれない所では記法と読まれうる文字。語の中の _（a_b）は読まれない */
const URL_MARK = /[\\`*$[\]]|~~|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|&#?\w+;/u;

/**
 * URL かメールアドレスをそのまま書いたリンクなら、その文字。題（動画の名前）のあるものは、そのままでは題を書けない。
 * www. で始まるものは < > で囲めず、自動のリンクと読まれるかが前後の文字で決まるので、記法と読まれうる文字があればそのまま書かない
 */
export function bareUrl({ url, title, children: [label, ...rest] }: Link): string | null {
  if (title || rest.length > 0 || label?.type !== 'text') return null;
  const { value } = label;
  // 自動のリンクは < で終わり、続く文字がタグと読まれて消える。< > で囲んだものは > で終わる
  if (/[<>]/.test(value)) return null;
  const bare = /^www\./i.test(value)
    ? url === `http://${value}` && !URL_MARK.test(value)
    : /^(?:https?|mailto):/i.test(url) && url.replace(/^mailto:/i, '') === value;
  return bare ? value : null;
}

/** 文字のまま書いた URL の中の 1 文字。空白・< >・|・角かっこと、URL を終わらせる日本語を除く */
const URL_CHAR = String.raw`(?!${BARE_URL_BREAK.source})[^\s<>|[\]]`;
/** 文字のまま書いた URL。角かっこは対になったもの（?x[]=1）だけを含み、終わりの句読点と括弧は除く（公開の変換の自動のリンクとほぼ同じ） */
const TEXT_URL = new RegExp(
  String.raw`(?:(?<![A-Za-z])https?://|(?<![\p{L}\p{N}@])www\.(?=[\w-]))(?:${URL_CHAR}|\[(?:${URL_CHAR})*\])*(?!${BARE_URL_BREAK.source})[\p{L}\p{N}/\\#$%&=@+^{}\x60-]`,
  'giu',
);
/** 文字のまま書いた URL の行き先。www. で始まるものは、公開の変換と同じく http:// を付ける。\ は、行き先では逃がす印と読まれる */
const textUrlTarget = (url: string) =>
  /^www/i.test(url) ? `http://${url.replaceAll('\\', '%5C')}` : url;

/** 書式のほかの節と、それに付いた書式 */
interface Run {
  node: PhrasingContent;
  formats: ReadonlySet<Format>;
}

/** 並びを、書式の入れ子のない 1 列にする。改行は文字にする。文字のまま書いた URL は、続く記号（** など）まで URL と読まれないよう、リンクの節にする */
function runsOf(
  nodes: readonly PhrasingContent[],
  formats: Run['formats'] = new Set(),
  inLink = false,
): Run[] {
  return nodes.flatMap((node): Run[] => {
    if (isEmphasized(node)) return runsOf(node.children, new Set([...formats, node.type]), inLink);
    if (node.type === 'link') {
      const children = nest(runsOf(node.children, new Set(), true));
      return [{ node: { ...node, children } as Link, formats }];
    }
    // 公開の変換は、段落の中の改行をそのまま改行にする
    if (node.type === 'break') return [{ node: { type: 'text', value: '\n' }, formats }];
    if (node.type !== 'text' || inLink) return [{ node, formats }];
    const runs: Run[] = [];
    let done = 0;
    for (const { 0: url, index } of node.value.matchAll(TEXT_URL)) {
      runs.push(
        { node: { type: 'text', value: node.value.slice(done, index) }, formats },
        {
          node: {
            type: 'link',
            url: textUrlTarget(url),
            children: [{ type: 'text', value: url }],
          },
          formats,
        },
      );
      done = index + url.length;
    }
    return [...runs, { node: { type: 'text', value: node.value.slice(done) }, formats }];
  });
}

/**
 * 1 列の節を、長く続く書式ほど外側になるよう入れ子にする。同じ書式を重ねるか隣り合わせると、記号が 1 続きになって
 * 強調と読まれない（太字かつ斜体のすぐあとの斜体の ***a****b* など）。open は、もう外側にある書式
 */
function nest(runs: readonly Run[], open: readonly Format[] = []): PhrasingContent[] {
  const nodes: PhrasingContent[] = [];
  for (let start = 0; start < runs.length; ) {
    let outer: Format | undefined;
    let end = start + 1;
    for (const format of runs[start]?.formats ?? []) {
      if (open.includes(format)) continue;
      let next = start + 1;
      while (runs[next]?.formats.has(format)) next++;
      if (outer === undefined || next > end) [outer, end] = [format, next];
    }
    const node = runs[start]?.node;
    if (outer !== undefined) {
      nodes.push({ type: outer, children: nest(runs.slice(start, end), [...open, outer]) });
    } else if (node !== undefined) {
      nodes.push(node);
    }
    start = end;
  }
  return nodes;
}

/**
 * 強調の記号の内と外の文字の種類。CommonMark は、内側が記号で外側が文字のとき（「は**「重要」**を」）に ** を強調と読まない。
 * 公開の変換は日本語の約物なら読むが、ほかの Markdown の道具に写しても崩れないよう、CommonMark の決まりで読まれる所に置く
 */
type CharKind = 'space' | 'mark' | 'letter';
const kindOf = (char: string): CharKind =>
  char === '' || /\s/.test(char) ? 'space' : /[\p{P}\p{S}]/u.test(char) ? 'mark' : 'letter';

/** 文字列の端の 1 文字（side が 0 なら初め、-1 なら終わり）。サロゲートペア（絵文字など）は 1 文字に数える。なければ空 */
const edgeChar = (text: string, side: 0 | -1): string =>
  [...(side === 0 ? text.slice(0, 2) : text.slice(-2))].at(side) ?? '';

/** 隣り合うか入れ子の ** と * は 1 続きの記号になり、その外の文字で強調と読まれるかが決まる。~~ は別の続き */
const sameRun = (format: Format, node: PhrasingContent): node is Emphasized =>
  isEmphasized(node) && (format === 'delete') === (node.type === 'delete');

/** 書式 format の記号の外側の文字の種類。next は隣の節、side は next の端（0 が初め、-1 が終わり）、outside は隣がないときの種類 */
function outerKind(
  format: Format,
  next: PhrasingContent | undefined,
  side: 0 | -1,
  outside: CharKind,
): CharKind {
  if (next === undefined) return outside;
  if (next.type === 'text') return kindOf(edgeChar(next.value, side));
  // リンクとコードは、記号（[ や `）で始まって終わる
  return sameRun(format, next) ? outerKind(format, next.children.at(side), side, 'mark') : 'mark';
}

/** 強調の初め（side が 0）か終わり（-1）から、そこにあると強調と読まれないものを取り出す。outside は外側の文字の種類 */
function takeEdge(node: Emphasized, side: 0 | -1, outside: CharKind): PhrasingContent[] {
  const taken: PhrasingContent[] = [];
  let outer = outside;
  const take = (...nodes: PhrasingContent[]) => {
    if (side === 0) taken.push(...nodes);
    else taken.unshift(...nodes);
    outer = outerKind(node.type, nodes.at(side === 0 ? -1 : 0), side === 0 ? -1 : 0, outer);
  };
  const drop = () => (side === 0 ? node.children.shift() : node.children.pop());
  for (;;) {
    const child = node.children.at(side);
    if (child === undefined) return taken;
    if (child.type === 'text') {
      const char = edgeChar(child.value, side);
      const kind = kindOf(char);
      // 空白はすべて、記号は、外側が文字のときに 1 つだけ出す（外に出した記号が外側になるので、残りの端が記号でも強調と読まれる）
      if (kind === 'letter' || (kind === 'mark' && outer !== 'letter')) return taken;
      child.value =
        side === 0 ? child.value.slice(char.length) : child.value.slice(0, -char.length);
      if (child.value === '') drop();
      take({ type: 'text', value: char });
    } else if (isEmphasized(child)) {
      take(...takeEdge(child, side, outer).map((inner) => emphasizeLabel(inner, node.type)));
      if (child.children.length === 0) {
        drop();
      } else if (sameRun(node.type, child) || outer !== 'letter') {
        return taken;
      } else {
        drop();
        take(child);
      }
    } else {
      if (outer !== 'letter') return taken;
      drop();
      take(emphasizeLabel(child, node.type));
    }
  }
}

/** 強調の外に出すリンクは、リンクの文字の強調にする（[ と ] が外側になる）。ほかの節は、強調を外す */
function emphasizeLabel(node: PhrasingContent, format: Format): PhrasingContent {
  if (node.type !== 'link' || bareUrl(node) !== null) return node;
  const label = [{ type: format, children: node.children }] as PhrasingContent[];
  const children = settleEmphasis(nest(runsOf(label, new Set(), true)), 'mark', 'mark');
  return { ...node, children } as Link;
}

/** 節の中の文字 */
const textIn = (node: PhrasingContent): string =>
  node.type === 'text' ? node.value : 'children' in node ? node.children.map(textIn).join('') : '';

/** 節に見える中身があるか */
const visible = (node: PhrasingContent): boolean =>
  node.type === 'text'
    ? node.value.trim() !== ''
    : !('children' in node) || node.children.some(visible);

/** 並びの終わりに足す。続く文字は 1 つの節にし（空白は 1 つにする）、続くコードは、間の ` が 1 続きになるのでまとめる */
function append(nodes: PhrasingContent[], node: PhrasingContent): void {
  const last = nodes.at(-1);
  if (last?.type === 'text' && node.type === 'text') {
    last.value += last.value.endsWith(' ') ? node.value.replace(/^ +/, '') : node.value;
  } else if (
    last?.type === 'inlineCode' &&
    node.type === 'inlineCode' &&
    !last.data?.math &&
    !node.data?.math
  ) {
    last.value += node.value;
  } else if (node.type !== 'text' || node.value !== '') {
    nodes.push(node);
  }
}

/**
 * 並びの強調を、公開の変換が強調と読む形に直す。強調と読まれなくなる端の空白・記号・コード・リンクは外に出し、
 * 見える中身のない強調とリンクは文字にする。before と after は、並びの外側の文字の種類
 */
function settleEmphasis(
  nodes: readonly PhrasingContent[],
  before: CharKind,
  after: CharKind,
): PhrasingContent[] {
  const settled: PhrasingContent[] = [];
  const shown = nodes
    .map((node): PhrasingContent => (visible(node) ? node : { type: 'text', value: textIn(node) }))
    .filter((node) => node.type !== 'text' || node.value !== '');
  shown.forEach((node, index) => {
    if (!('children' in node)) {
      append(settled, node);
      return;
    }
    // 外側は、囲む記号（** や [）
    const children = settleEmphasis(node.children, 'mark', 'mark');
    if (!isEmphasized(node)) {
      append(settled, { ...node, children } as Link);
      return;
    }
    const emphasis = { ...node, children } as Emphasized;
    for (const taken of takeEdge(emphasis, 0, outerKind(node.type, settled.at(-1), -1, before))) {
      append(settled, taken);
    }
    const tail = takeEdge(emphasis, -1, outerKind(node.type, shown[index + 1], 0, after));
    if (emphasis.children.length > 0) append(settled, emphasis);
    for (const taken of tail) append(settled, taken);
  });
  return settled;
}

/** 改行と、その前後の空白。空白の並びの先頭からだけ読み、改行のない長い並びで手間が長さの 2 乗にならないようにする */
const BREAK = /(?<!\s)\s*\n\s*/g;

/**
 * 改行の前後の空白を除く（行の頭の空白は、字下げのコードなどに読まれる）。空の行は、段落のすぐ下と表のセルでだけ残す。
 * 表のセルの改行は、書き出すときに <br> にする（rich-markdown.ts）
 */
function settleBreaks(nodes: readonly PhrasingContent[], type: Line['type'], nested = false): void {
  for (const node of nodes) {
    if (node.type === 'text') {
      node.value = node.value.replace(BREAK, (space) => {
        // 見出しは 1 行なので、改行を空白にする
        if (type === 'heading') return ' ';
        if (type === 'tableCell') return space.replace(/[^\n]+/g, '');
        return /\n[^\n]*\n/.test(space) && !nested ? '\n\n' : '\n';
      });
    } else if (node.type === 'inlineCode') {
      node.value = node.value.replace(BREAK, type === 'tableCell' && !node.data?.math ? '\n' : ' ');
    } else if ('children' in node) {
      settleBreaks(node.children, type, true);
    }
  }
}

/** 木の中の文字の並びを整え、中身のなくなった段落と見出しを除く。残った並びを返す。outside は、並びの前後に続く文字の種類 */
export function settleLines(parent: Parent, outside: CharKind = 'space'): Line[] {
  const lines: Line[] = [];
  parent.children = parent.children.filter((node) => {
    if (node.type !== 'paragraph' && node.type !== 'heading' && node.type !== 'tableCell') {
      if ('children' in node) lines.push(...settleLines(node));
      return true;
    }
    node.children = settleEmphasis(nest(runsOf(node.children)), outside, outside);
    settleBreaks(node.children, node.type);
    const first = node.children.at(0);
    const last = node.children.at(-1);
    if (first?.type === 'text') first.value = first.value.trimStart();
    if (last?.type === 'text') last.value = last.value.trimEnd();
    if (node.type !== 'tableCell' && !node.children.some(visible)) return false;
    lines.push(node);
    return true;
  });
  return lines;
}

/**
 * 行の頭にあると塊になる書き方。見出し・リスト・引用・囲み・コードブロック・区切り線と表の区切り・タスク・参照と脚注の定義。
 * 番号のリストは、数字のあとの . か ) を逃がす
 */
const LINE_MARK =
  /^(?:#{1,6}(?=\s|$)|[-+](?=\s|$)|>|:::|~~~|[-=|:][-=|:\s]*$|_[_\s]*$|(\d{1,9})[.)](?=\s|$)|\[[ xX]\](?=\s|$)|\[[^\]]+\]:)/;
/** 行の中で記法になりうる記号の並び */
const INLINE_MARK = /\*+|_+|~+|\$+|`+|#+|[\\<&![\]|]/g;
const ENTITY = /^&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]{1,31});/;
const WIKILINK = new RegExp(String.raw`\[\[${WIKILINK_TITLE}\]\]`, 'y');
/** 逃がせる文字（ASCII の記号） */
const PUNCTUATION = /[!-/:-@[-`{-~]/g;

/** source の open と close の $ が、組になって数式と読まれるか（公開の変換の math-text.ts と同じ決まり） */
const pairsAsMath = (source: string, open: number, close: number): boolean =>
  close !== -1 &&
  !/\s/.test(source[open + 1] ?? '') &&
  !/\s/.test(source[close - 1] ?? '') &&
  !/\d/.test(source[close + 1] ?? '');

/** 並びの原文の index にある記号 mark が、記法と読まれうるか。読まれないことがはっきりしている所は、逃がさずに読みやすく残す */
function readsAsMark(source: string, mark: string, index: number, line: Line): boolean {
  const end = index + mark.length;
  const before = edgeChar(source.slice(Math.max(0, index - 2), index), -1) || '\n';
  const after = edgeChar(source.slice(end, end + 2), 0) || '\n';
  const spaced = kindOf(before) === 'space' && kindOf(after) === 'space';
  switch (mark[0]) {
    case '*':
      return !spaced || before === '\n';
    case '_':
      return !spaced && !(kindOf(before) === 'letter' && kindOf(after) === 'letter');
    case '~':
      // 取り消し線は ~~ だけで、組になる ~~ があるときだけ
      return (
        mark.length > 1 &&
        !spaced &&
        (source.includes('~~', end) || (index > 0 && source.lastIndexOf('~~', index - 1) !== -1))
      );
    case '`':
      return true;
    case '#':
      // 見出しの終わりの # の並びは、見出しの記号と読まれて消える
      return line.type === 'heading' && after === '\n' && /\s/.test(before);
    case '\\':
      return /[!-/:-@[-`{-~\n]/.test(after);
    case '<':
      return /[A-Za-z/!?]/.test(after);
    case '&':
      return ENTITY.test(source.slice(index, index + 40));
    case '!':
      return after === '[';
    case '[':
      WIKILINK.lastIndex = index;
      return WIKILINK.test(source);
    case ']':
      return after === '(';
    case '|':
      return line.type === 'tableCell';
    default:
      return false;
  }
}

/**
 * 並びの中の、記法に見える文字を \ で逃がす。記法は書式の境目をまたいでも組になる（太字の $ と、あとの太字の $ など）ので、
 * 並び全体の原文を作って決める。書き出しの道具の逃がしは、記号の多い段落で手間が長さの 2 乗になり、
 * snake_case のような文字も逃がして読みにくくするので使わない
 */
export function escapeLine(line: Line): void {
  let source = '';
  /** コード・数式・URL の中にも $ があるか。逃がせないので、文字の $ と組になりうる */
  let dollars = false;
  /** 取り消し線があるか。文字の ~~ はその記号と組に、記号の隣の 1 つの ~ は続きになりうる */
  let struck = false;
  /** 記法と読まれうる文字のある URL を、そのまま書いた所のうち最後のもの。閉じていない [ のあとでは、自動のリンクと読まれない */
  let markedUrl = -1;
  const texts: { node: Text; start: number; label: boolean }[] = [];
  const write = (nodes: readonly PhrasingContent[], label: boolean) => {
    for (const node of nodes) {
      if (node.type === 'text') {
        texts.push({ node, start: source.length, label });
        // 表のセルの改行は <br> と書くので、前後の文字は、空白ではなく記号の隣にある
        source += line.type === 'tableCell' ? node.value.replaceAll('\n', '>') : node.value;
      } else if (node.type === 'inlineCode') {
        source += '`';
        dollars ||= node.data?.math === true || node.value.includes('$');
      } else if (node.type === 'link') {
        dollars ||= node.url.includes('$');
        const bare = bareUrl(node);
        if (bare !== null && URL_MARK.test(bare)) markedUrl = source.length;
        source += '[';
        if (bare === null) write(node.children, true);
        source += '](x)';
      } else if (isEmphasized(node)) {
        // 記号の代わり。同じ記号の文字が続いていても、並びを見分けられるよう、逃がさない記号にする
        source += '"';
        write(node.children, label);
        source += '"';
        struck ||= node.type === 'delete';
      } else {
        source += '<x>';
      }
    }
  };
  write(line.children, false);

  /** 逃がす位置 */
  const escaped = new Uint8Array(source.length);
  if (line.type === 'paragraph') {
    let start = 0;
    for (const text of source.split('\n')) {
      const mark = LINE_MARK.exec(text);
      if (mark !== null) escaped[start + (mark[1]?.length ?? 0)] = 1;
      start += text.length + 1;
    }
  }
  /** 逃がさない $ のうち、いちばん左のもの。数式は次の逃がしていない $ で閉じるので、後ろから決める */
  let dollar = -1;
  for (const { 0: mark, index } of [...source.matchAll(INLINE_MARK)].reverse()) {
    const unsafe = mark.startsWith('$')
      ? dollars || mark.length > 1 || pairsAsMath(source, index, dollar)
      : (struck &&
          mark.startsWith('~') &&
          (mark.length > 1 || source[index - 1] === '"' || source[index + 1] === '"')) ||
        (mark === '[' && index < markedUrl) ||
        readsAsMark(source, mark, index, line);
    if (unsafe) escaped.fill(1, index, index + mark.length);
    else if (mark === '$') dollar = index;
  }
  const refs = new Uint8Array(source.length);
  for (const pattern of [MENTION_REF, NOTE_NUMBER_REF]) {
    for (const { index } of source.matchAll(pattern)) refs[index] = 1;
  }

  for (const { node, start, label } of texts) {
    node.value = node.value.replace(PUNCTUATION, (char, offset: number) => {
      const at = start + offset;
      // リンクの文字の中の角かっこは、リンクの文字の終わりと読まれる。メンションと番号は、リンクの中では読まれない
      const special = label ? char === '[' || char === ']' : refs[at] === 1;
      return special || escaped[at] === 1 ? `\\${char}` : char;
    });
  }
}
