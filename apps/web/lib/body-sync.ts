import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

/** 構文木 */
type Tree = ReturnType<typeof syntaxTree>;
/** 構文木の節 */
type SyntaxNode = Tree['topNode'];

/** 原稿の見出し。from は見出しの行の初めの位置、line は行番号（1 から）、level は段（1〜6） */
export interface SourceHeading {
  from: number;
  line: number;
  level: number;
  text: string;
}

const ATX = /^ATXHeading([1-6])$/;
const SETEXT = /^SetextHeading([12])$/;

/** 見出しの文字。# と、閉じの #・下線の行を除く */
function headingText(state: EditorState, from: number, to: number, setext: boolean): string {
  const first = state.doc.lineAt(from);
  if (setext) return state.sliceDoc(from, Math.min(to, first.to)).trim();
  return first.text
    .replace(/^\s*#{1,6}/, '')
    .replace(/(^|\s)#+\s*$/, '')
    .trim();
}

/**
 * 原稿の最上位に書いた見出しを、原稿の順に返す。公開の変換が節にする見出し（引用・リストの中は除く）と同じ並びになり、
 * プレビューの見出しと出現の順で対応づけられる。文字のない見出しも対応のために返す。
 * tree はより先まで読んだ構文木（ensureSyntaxTree）。なければ状態が持つ構文木（文書の初めの一部だけのことがある）
 */
export function sourceHeadings(
  state: EditorState,
  tree: Tree = syntaxTree(state),
): SourceHeading[] {
  const headings: SourceHeading[] = [];
  const top = tree.topNode;
  for (let node = top.firstChild; node !== null; node = node.nextSibling) {
    const atx = ATX.exec(node.name);
    const setext = SETEXT.exec(node.name);
    const level = atx?.[1] ?? setext?.[1];
    if (level === undefined) continue;
    headings.push({
      from: node.from,
      line: state.doc.lineAt(node.from).number,
      level: Number(level),
      text: headingText(state, node.from, node.to, setext !== null),
    });
  }
  return headings;
}

/**
 * 本文の最上位の要素（原稿は構文木の最上位の節、プレビューは本文の直下の要素）を、位置の対応に使う種類に分けたもの。
 * heading は見出し、tall は原稿では短いのにプレビューでは高くなるもの（段落の初めの画像と Mermaid の図。top と bottom はその画像・図の端）、
 * other はそのほか。tall の key は両側で同じものを見分ける値（画像は URL、図は記述）。P は位置の表し方
 */
export type SyncBlock<P> =
  | { kind: 'heading'; top: P }
  | { kind: 'tall'; key: string; top: P; bottom: P }
  | { kind: 'other'; top: P };

/** 対にする中ほどの表の大きさの上限。これを超える食い違いは、見出しだけを前から順に対にする（追従はスクロールのたびに対にし直す） */
const MAX_PAIRING_CELLS = 200_000;

/** 対にならなかった見出しと高くなるものを、そのほか（other）にする */
const keep = <P>(blocks: readonly SyncBlock<P>[], paired: Set<number>): SyncBlock<P>[] =>
  blocks.map((block, index) =>
    block.kind === 'other' || paired.has(index) ? block : { kind: 'other', top: block.top },
  );

/**
 * 両側の見出しと高くなるものを、本文の順を保ったまま最も多く対にし（最長共通部分列）、対にならないものはそのほか（other）にする。
 * 見出しは見出しどうし、高くなるものは key が同じものどうしを対にする。原稿とプレビューの読み方が食い違って
 * 片側だけが高くなるものと数えても、同じ値の画像が繰り返しても、そこより後ろの対応がずれないようにする。
 * 見出しはどれも同じ値なので、片側だけの見出しがあると、次に両側で対になる画像・図までは見出しが 1 つずつずれて対になる
 */
export function pairBlocks<A, B>(
  a: readonly SyncBlock<A>[],
  b: readonly SyncBlock<B>[],
): [SyncBlock<A>[], SyncBlock<B>[]] {
  const marked = <P>(blocks: readonly SyncBlock<P>[]) =>
    blocks.flatMap((block, index) =>
      block.kind === 'other'
        ? []
        : [{ index, key: block.kind === 'tall' ? `tall:${block.key}` : 'heading' }],
    );
  const x = marked(a);
  const y = marked(b);
  const pairedA = new Set<number>();
  const pairedB = new Set<number>();
  const pair = (i: number, j: number) => {
    pairedA.add(x[i]?.index ?? -1);
    pairedB.add(y[j]?.index ?? -1);
  };
  const same = (i: number, j: number) => x[i]?.key === y[j]?.key;
  // 初めと終わりの同じ並びはそのまま対にする（ふつうは両側がほぼ同じなので、ここでほとんど決まる）
  let start = 0;
  while (start < x.length && start < y.length && same(start, start)) pair(start, start++);
  let endX = x.length;
  let endY = y.length;
  while (endX > start && endY > start && same(endX - 1, endY - 1)) pair(--endX, --endY);
  // 食い違う中ほどだけを最長共通部分列で対にする。大きすぎれば手間を抑えるため、中ほどの見出しだけを前から順に対にする
  const rows = endX - start;
  const width = endY - start + 1;
  if (rows * width > MAX_PAIRING_CELLS) {
    const headingsIn = (marks: typeof x, end: number) =>
      marks.slice(start, end).flatMap((mark, i) => (mark.key === 'heading' ? [start + i] : []));
    const headingsX = headingsIn(x, endX);
    const headingsY = headingsIn(y, endY);
    for (let k = 0; k < Math.min(headingsX.length, headingsY.length); k++) {
      pair(headingsX[k] ?? -1, headingsY[k] ?? -1);
    }
    return [keep(a, pairedA), keep(b, pairedB)];
  }
  // longest(i, j) は中ほどの x の i 番目以降と y の j 番目以降で対にできる数
  const table = new Array<number>((rows + 1) * width).fill(0);
  const longest = (i: number, j: number) => table[i * width + j] ?? 0;
  const middle = (i: number, j: number) => same(start + i, start + j);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = width - 2; j >= 0; j--) {
      table[i * width + j] = middle(i, j)
        ? longest(i + 1, j + 1) + 1
        : Math.max(longest(i + 1, j), longest(i, j + 1));
    }
  }
  for (let i = 0, j = 0; i < rows && j < width - 1; ) {
    if (middle(i, j) && longest(i, j) === longest(i + 1, j + 1) + 1) {
      pair(start + i++, start + j++);
    } else if (longest(i + 1, j) >= longest(i, j + 1)) i++;
    else j++;
  }
  return [keep(a, pairedA), keep(b, pairedB)];
}

/**
 * 原稿とプレビューで位置を対応づける目印を、本文の順に返す。原稿とプレビューの両方を（pairBlocks のあとに）この決まりで数えるので、同じ並びになる。
 * 見出しは上端。高くなるもの（tall）は上端・下端と、すぐ次の要素の上端。画像（図）の行までは画像の中、次の行からは画像の下に合わせ、
 * 次の要素（表など）の初めどうしもそろえる
 */
export function syncMarks<P>(blocks: readonly SyncBlock<P>[]): P[] {
  return blocks.flatMap((block, index) => {
    if (block.kind === 'heading') return [block.top];
    if (block.kind === 'other') return [];
    const next = blocks[index + 1];
    return next === undefined ? [block.top, block.bottom] : [block.top, block.bottom, next.top];
  });
}

/** 画像の URL を見分ける値にする。プレビューの src は URL の決まりで逃がした形なので、逃がしを戻してそろえる */
export function imageKey(url: string): string {
  try {
    return `image:${decodeURI(url)}`;
  } catch {
    return `image:${url}`;
  }
}

/** Mermaid の図の記述を見分ける値にする。囲みの字下げは公開の変換が除くので、各行の前後の空白と末尾の空行は見ない */
export const diagramKey = (source: string) =>
  `mermaid:${source
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim()}`;

/** 文字参照の名前のうち、URL に書くもの */
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** 番号の文字参照の番号を文字にする。文字にしない番号（制御文字・サロゲート・非文字・範囲の外）は、公開の変換と同じく置き換えの文字にする */
function numericCharacter(code: number): string {
  const invalid =
    code < 9 ||
    code === 11 ||
    (code > 13 && code < 32) ||
    (code > 126 && code < 160) ||
    (code > 55295 && code < 57344) ||
    (code > 64975 && code < 65008) ||
    (code & 65535) === 65535 ||
    (code & 65535) === 65534 ||
    code > 1114111;
  return invalid ? '\uFFFD' : String.fromCodePoint(code);
}

/**
 * Markdown の URL の逃がし（\ の後ろの記号と文字参照）を、公開の変換と同じく 1 回の置き換えで戻す。
 * 名前の文字参照は URL に書く 5 つ（ENTITIES）だけを戻し、ほかは残す（その画像は対にならず、前後が割合の対応になる）
 */
function unescapeUrl(url: string): string {
  return url.replace(
    /\\([!-/:-@[-`{-~])|&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{0,30});/g,
    (whole, escaped: string | undefined, name: string | undefined) => {
      if (escaped !== undefined) return escaped;
      if (name === undefined) return whole;
      if (/^#[xX]/.test(name)) return numericCharacter(Number.parseInt(name.slice(2), 16));
      if (name.startsWith('#')) return numericCharacter(Number.parseInt(name.slice(1), 10));
      return ENTITIES[name] ?? whole;
    },
  );
}

/**
 * 段落の初めの、URL を書く形（![…](…)）の画像。前に何も書いていない画像だけ（HTML も公開の変換が文字のまま出すので、文字と同じ）。
 * 参照の形（![…][…]）は URL がここでは分からないので数えない
 */
function leadingImage(
  state: EditorState,
  paragraph: SyntaxNode,
): { node: SyntaxNode; url: string } | null {
  const node = paragraph.firstChild;
  if (node?.name !== 'Image') return null;
  if (state.sliceDoc(paragraph.from, node.from).trim() !== '') return null;
  const inline = node
    .getChildren('LinkMark')
    .some((mark) => state.sliceDoc(mark.from, mark.to) === '(');
  if (!inline) return null;
  const url = node.getChild('URL');
  const text = url === null ? '' : state.sliceDoc(url.from, url.to);
  return { node, url: unescapeUrl(text.replace(/^<(.*)>$/, '$1')) };
}

/** 原稿では短いのにプレビューでは高くなる部分と、その見分ける値。段落の初めの画像と、Mermaid の図（```mermaid、```mermaid:ファイル名）の全体 */
function tallPart(
  state: EditorState,
  node: SyntaxNode,
): { from: number; to: number; key: string } | null {
  if (node.name === 'Paragraph') {
    const image = leadingImage(state, node);
    return image && { from: image.node.from, to: image.node.to, key: imageKey(image.url) };
  }
  const info = node.name === 'FencedCode' ? node.getChild('CodeInfo') : null;
  if (info === null || !/^mermaid([\s:]|$)/.test(state.sliceDoc(info.from, info.to))) return null;
  const code = node.getChild('CodeText');
  const source = code === null ? '' : state.sliceDoc(code.from, code.to);
  return { from: node.from, to: node.to, key: diagramKey(source) };
}

/**
 * 原稿の最上位の節を、位置の対応に使う種類に分けて返す（プレビューの本文の直下の要素と同じ並び）。
 * place は文書の中の位置と、その行の上端（top）か下端（bottom）かを、使う位置の表し方にする
 */
export function sourceBlocks<P>(
  state: EditorState,
  place: (at: number, edge: 'top' | 'bottom') => P,
): SyncBlock<P>[] {
  const blocks: SyncBlock<P>[] = [];
  for (let node = syntaxTree(state).topNode.firstChild; node !== null; node = node.nextSibling) {
    if (ATX.test(node.name) || SETEXT.test(node.name)) {
      blocks.push({ kind: 'heading', top: place(node.from, 'top') });
      continue;
    }
    const tall = tallPart(state, node);
    blocks.push(
      tall === null
        ? { kind: 'other', top: place(node.from, 'top') }
        : {
            kind: 'tall',
            key: tall.key,
            top: place(tall.from, 'top'),
            bottom: place(tall.to, 'bottom'),
          },
    );
  }
  return blocks;
}

/**
 * 本文の中の位置を、目印（syncMarks）で区切った節と節の中の割合で表したもの。
 * section は何番目の目印からの節か（0 から。最初の目印より前は -1）、fraction は節の初めから終わりまでの 0〜1
 */
export interface SyncPosition {
  section: number;
  fraction: number;
}

/** section の節の初めと終わり。breaks は目印の位置（本文の上端から。原稿の順）、end は本文の高さ */
function span(breaks: readonly number[], end: number, section: number): [number, number] {
  const from = section < 0 ? 0 : (breaks[section] ?? end);
  const to = breaks[section + 1] ?? end;
  return [from, Math.max(from, to)];
}

/** 本文の上端から offset の位置が、どの節のどこにあるか */
export function positionAt(breaks: readonly number[], end: number, offset: number): SyncPosition {
  const at = Math.min(Math.max(offset, 0), end);
  const section = breaks.findLastIndex((top) => top <= at);
  const [from, to] = span(breaks, end, section);
  return { section, fraction: to > from ? (at - from) / (to - from) : 0 };
}

/**
 * position の節の同じ割合の位置（本文の上端から）。目印が足りない（プレビューがまだ前の原稿のもの）ときは本文の末尾
 */
export function offsetOf(
  breaks: readonly number[],
  end: number,
  { section, fraction }: SyncPosition,
): number {
  if (section >= breaks.length) return end;
  const [from, to] = span(breaks, end, section);
  return from + (to - from) * fraction;
}
