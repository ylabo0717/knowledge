import { MENTION_REF, NOTE_NUMBER_REF } from '@knowledge/contract';
import type { Root as MdastRoot, Paragraph, PhrasingContent, Text } from 'mdast';
import type { Processor } from 'unified';
import { SKIP, visit } from 'unist-util-visit';

/** 原文の中の範囲。start から end の手前まで（UTF-16 の添字） */
export interface SourceRange {
  start: number;
  end: number;
}

/** 本文の段落。原文の一部を文字として書き換えてよい所を決めるのに使う */
export interface TextBlock {
  /** すぐ上の最上位の見出しの文字（Heading の text と同じ）。最初の見出しより前か、見出しに文字がなければ null */
  heading: string | null;
  /** 段落の原文の範囲。引用やリストの中で行をまたぐと、間に > や字下げが入る */
  range: SourceRange;
  /**
   * 原文の文字と画面の文字が 1 対 1 に対応する所（原文の順）。装飾・リンク・コード・数式・画像・HTML・#番号・@名前・URL の中と、
   * 逃がした記号か文字参照のある行は含めない。行と、間に挟まる記法で分け、隣り合ってもつながない
   */
  plain: SourceRange[];
}

/** URL を分ける前の、段落の子の並び。remark-gfm と remarkBareUrls が文字を分けると、分けた文字の位置が失われるので控えておく */
type Children = Map<Paragraph, PhrasingContent[]>;

/** 文字を分ける処理より先に、段落の子の並びを控える。先に足したものから順に使われるので、ほかの構文のあとに use する */
export function remarkKeepChildren(this: Processor, kept: Children) {
  const data = this.data();
  data.fromMarkdownExtensions ??= [];
  data.fromMarkdownExtensions.unshift({
    transforms: [
      (tree: MdastRoot) => {
        visit(tree, 'paragraph', (node) => {
          kept.set(node, [...node.children]);
        });
      },
    ],
  });
}

/** 中の段落を、本文の段落として扱う節。ほかの節（見出し・表・脚注の定義など）の中の文字は扱わない */
const CONTAINERS = new Set([
  'root',
  'blockquote',
  'list',
  'listItem',
  'containerBlock',
  'detailsContent',
]);

/** 本文の段落（原文の順）。kept は、この木を作るときに remarkKeepChildren が控えたもの */
export function paragraphsIn(
  tree: MdastRoot,
  markdown: string,
  kept: Children,
): Omit<TextBlock, 'heading'>[] {
  const found: Omit<TextBlock, 'heading'>[] = [];
  visit(tree, (node) => {
    if (CONTAINERS.has(node.type)) return;
    const range = node.type === 'paragraph' && rangeOf(node);
    if (range) {
      const children = kept.get(node) ?? [];
      found.push({ range, plain: plainIn(children, node.children, markdown) });
    }
    return SKIP;
  });
  return found;
}

function rangeOf({ position }: Paragraph | Text): SourceRange | undefined {
  const start = position?.start.offset;
  const end = position?.end.offset;
  return start === undefined || end === undefined ? undefined : { start, end };
}

/** 段落の子（URL を分ける前の children と、分けたあとの split）のうち、文字のまま画面に出る所 */
function plainIn(
  children: PhrasingContent[],
  split: PhrasingContent[],
  markdown: string,
): SourceRange[] {
  const plain: SourceRange[] = [];
  let next = 0;
  for (const child of children) {
    if (child.type !== 'text') {
      next++;
      continue;
    }
    // 1 つの文字を分けたものは、つなぐと元の文字に戻る
    const refs: SourceRange[] = [];
    let at = 0;
    do {
      const part = split[next++];
      const text = part ? textIn(part) : '';
      const found = part?.type === 'text' ? refsIn(text) : [wholeOf(text)];
      for (const { start, end } of found) refs.push({ start: at + start, end: at + end });
      at += text.length;
    } while (at < child.value.length && next < split.length);
    for (const range of plainLines(child, refs, markdown)) plain.push(range);
  }
  return plain;
}

/** 文字の中の #番号 と @名前。相手がいてリンクになるかによらず、読む人や時によって変わるので文字として扱わない */
function refsIn(text: string): SourceRange[] {
  return [...text.matchAll(NOTE_NUMBER_REF), ...text.matchAll(MENTION_REF)]
    .map((m) => ({ start: m.index, end: m.index + m[0].length }))
    .sort((a, b) => a.start - b.start);
}

const wholeOf = (text: string): SourceRange => ({ start: 0, end: text.length });

const textIn = (node: PhrasingContent): string =>
  'value' in node ? node.value : 'children' in node ? node.children.map(textIn).join('') : '';

/** 文字の節の、refs を除いた所の原文の範囲。原文の行（引用の印と字下げと行末の空白を除く）が画面の行と同じものだけ */
function plainLines(node: Text, refs: SourceRange[], markdown: string): SourceRange[] {
  const range = rangeOf(node);
  if (range === undefined) return [];
  const source = markdown.slice(range.start, range.end);
  const written = linesOf(source);
  const shown = linesOf(node.value);
  if (written.length !== shown.length) return [];

  const plain: SourceRange[] = [];
  let next = 0;
  for (const [i, line] of shown.entries()) {
    const text = node.value.slice(line.start, line.end);
    const { start = 0, end = 0 } = written[i] ?? {};
    const raw = source.slice(start, end);
    const indent = i === 0 ? 0 : raw.length - raw.replace(/^[ \t>]+/, '').length;
    const matches = raw.slice(indent).trimEnd() === text.trimEnd();
    const push = (from: number, to: number) => {
      const shift = range.start + start + indent - line.start;
      if (matches && from < to) plain.push({ start: from + shift, end: to + shift });
    };
    let from = line.start;
    for (let ref = refs[next]; ref !== undefined && ref.start < line.end; ref = refs[++next]) {
      push(from, ref.start);
      from = ref.end;
    }
    push(from, line.end);
  }
  return plain;
}

function linesOf(text: string): SourceRange[] {
  const lines: SourceRange[] = [];
  let start = 0;
  for (const m of text.matchAll(/\r\n?|\n/g)) {
    lines.push({ start, end: m.index });
    start = m.index + m[0].length;
  }
  lines.push({ start, end: text.length });
  return lines;
}
