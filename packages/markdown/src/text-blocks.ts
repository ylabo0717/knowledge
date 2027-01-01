import { MENTION_REF, NOTE_NUMBER_REF } from '@knowledge/contract';
import type { Root as MdastRoot, Nodes, Paragraph, PhrasingContent, Text } from 'mdast';
import type { Processor } from 'unified';
import { visit } from 'unist-util-visit';
import { restoreMarks } from './escaped-marks.ts';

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

/**
 * 画面に出る文字を、出る順に分けたもの。原文の範囲は、TextBlock の plain の所。文字列は、画面には出るが原文とそろわない文字
 * （装飾・コード・見出し・表の中など）。null は、画面に何が出るかをここでは決められない所（番号・名前・URL・数式・画像・図など）
 */
export type ShownPart = SourceRange | string | null;

/** 画面に出る文字が、中の節の文字だけの節 */
const TRANSPARENT = new Set([
  ...['root', 'blockquote', 'list', 'listItem', 'containerBlock', 'detailsContent'],
  ...['heading', 'tableCell', 'emphasis', 'strong', 'delete', 'link'],
]);
/** 本文の文字としては何も出ない節 */
const SILENT = new Set(['definition', 'thematicBreak', 'break', 'footnoteReference']);

/**
 * 本文の段落（原文の順）と、画面に出る文字。kept は、この木を作るときに remarkKeepChildren が控えたもの。
 * 段落は、引用・リスト・メッセージ・アコーディオンの中のものも含み、脚注の定義の中のものは含めない
 */
export function paragraphsIn(
  tree: MdastRoot,
  markdown: string,
  kept: Children,
): { paragraphs: Omit<TextBlock, 'heading'>[]; shown: ShownPart[] } {
  const paragraphs: Omit<TextBlock, 'heading'>[] = [];
  const shown: ShownPart[] = [];
  let hasFootnotes = false;
  const read = (node: Nodes) => {
    if (node.type === 'paragraph') {
      const from = shown.length;
      readInline(kept.get(node) ?? [], node.children);
      const range = rangeOf(node);
      if (range) paragraphs.push({ range, plain: shown.slice(from).filter(isRange) });
    } else if (node.type === 'footnoteDefinition') hasFootnotes = true;
    else if (node.type === 'table') {
      // 見出しの行より多い升目は、画面に出ない
      const columns = node.children[0]?.children.length;
      for (const row of node.children) row.children.slice(0, columns).forEach(read);
    } else if (TRANSPARENT.has(node.type) && 'children' in node && !mayBeCard(node)) {
      for (const child of node.children) read(child);
    } else if (!SILENT.has(node.type)) {
      for (const part of leafParts(node)) shown.push(part);
    }
  };
  /** 段落の子（URL を分ける前の children と、分けたあとの split） */
  const readInline = (children: PhrasingContent[], split: PhrasingContent[]) => {
    let next = 0;
    for (const child of children) {
      if (child.type !== 'text') {
        read(child);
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
      for (const part of linesIn(child, refs, markdown)) shown.push(part);
    }
  };
  read(tree);
  // 脚注は、書いた所ではなく本文の終わりに出る
  if (hasFootnotes) shown.push(null);
  return {
    paragraphs,
    shown: shown.map((part) => (typeof part === 'string' ? restoreMarks(part) : part)),
  };
}

const isRange = (part: ShownPart): part is SourceRange => part !== null && typeof part === 'object';

/** 画面がカードにすることがあるリンク（URL をそのまま書いたものと、添付ファイル） */
const mayBeCard = (node: Nodes) =>
  node.type === 'link' && (node.url.includes(textIn(node)) || node.url.startsWith('/files/'));

/** 中に節を持たない節の、画面に出る文字 */
function leafParts(node: Nodes): ShownPart[] {
  if (node.type === 'text') return textParts(node.value);
  if (node.type === 'inlineCode') return [node.value];
  // 言語の指定に付けた名前が、前に出ることがある。図は絵になる
  if (node.type === 'code') return [null, node.lang?.startsWith('mermaid') ? null : node.value];
  return [null];
}

function textParts(text: string): ShownPart[] {
  const parts: ShownPart[] = [];
  let from = 0;
  for (const { start, end } of refsIn(text)) {
    parts.push(text.slice(from, start), null);
    from = end;
  }
  parts.push(text.slice(from));
  return parts;
}

function rangeOf({ position }: Paragraph | Text): SourceRange | undefined {
  const start = position?.start.offset;
  const end = position?.end.offset;
  return start === undefined || end === undefined ? undefined : { start, end };
}

/** 文字の中の #番号 と @名前。相手がいてリンクになるかによらず、読む人や時によって変わるので文字として扱わない */
function refsIn(text: string): SourceRange[] {
  return [...text.matchAll(NOTE_NUMBER_REF), ...text.matchAll(MENTION_REF)]
    .map((m) => ({ start: m.index, end: m.index + m[0].length }))
    .sort((a, b) => a.start - b.start);
}

const wholeOf = (text: string): SourceRange => ({ start: 0, end: text.length });

const textIn = (node: Nodes): string =>
  'value' in node ? node.value : 'children' in node ? node.children.map(textIn).join('') : '';

/** 段落の文字の節の、行ごとの文字。原文の行（引用の印と字下げと行末の空白を除く）が画面の行と同じものは、原文の範囲で返す */
function linesIn(node: Text, refs: SourceRange[], markdown: string): ShownPart[] {
  const range = rangeOf(node);
  const source = range ? markdown.slice(range.start, range.end) : '';
  const written = linesOf(source);
  const shown = linesOf(node.value);
  const aligned = range !== undefined && written.length === shown.length;

  const parts: ShownPart[] = [];
  let next = 0;
  for (const [i, line] of shown.entries()) {
    const text = node.value.slice(line.start, line.end);
    const { start = 0, end = 0 } = written[i] ?? {};
    const raw = source.slice(start, end);
    const indent = i === 0 ? 0 : raw.length - raw.replace(/^[ \t>]+/, '').length;
    const matches = aligned && raw.slice(indent).trimEnd() === text.trimEnd();
    const push = (from: number, to: number) => {
      if (from >= to) return;
      const shift = (range?.start ?? 0) + start + indent - line.start;
      parts.push(matches ? { start: from + shift, end: to + shift } : node.value.slice(from, to));
    };
    let from = line.start;
    for (let ref = refs[next]; ref !== undefined && ref.start < line.end; ref = refs[++next]) {
      push(from, ref.start);
      parts.push(null);
      from = ref.end;
    }
    push(from, line.end);
  }
  return parts;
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
