import type { OfficeContentNode as Node } from 'officeparser';

/**
 * officeparser が読んだ Office ファイルと HTML の木を、Markdown の形の文字にする。人と AI がそのまま読み、文字の一致で探すためのもので、
 * 画面で描き直すためのものではない。そこで、officeparser の Markdown への変換は使わない（記号を \ で逃がし、途中で太字になる言葉に ** を挟むので、
 * 書いたとおりの言葉（[重要] など）で探せない。大きな表では時間も長くかかる）。
 * worker スレッドで動くので、TypeScript だけの書き方（enum など）は使わない
 */
export function toMarkdown(nodes: readonly Node[]): string {
  const blocks: Block[] = [];
  appendBlocks(blocks, nodes);
  return joinBlocks(blocks);
}

/** 段落・見出し・リストの項目・表など、前後と行を分けるまとまり */
interface Block {
  text: string;
  /** リストの項目。続く項目とは空行をはさまない */
  listItem: boolean;
}

function joinBlocks(blocks: readonly Block[]): string {
  let out = '';
  blocks.forEach((block, i) => {
    if (i > 0) out += block.listItem && blocks[i - 1]?.listItem ? '\n' : '\n\n';
    out += block.text;
  });
  return out;
}

/** 木を順にたどり、まとまりごとの文字を blocks に足す。文字のない（空白だけの）まとまりは足さない */
function appendBlocks(blocks: Block[], nodes: readonly Node[]): void {
  const push = (text: string, listItem = false) => {
    if (text.trim() !== '') blocks.push({ text, listItem });
  };
  for (const part of splitRuns(nodes)) {
    if (Array.isArray(part)) {
      push(textOfRun(part));
    } else {
      switch (part.type) {
        case 'heading': {
          const text = lineOf(part.children ?? []);
          if (text !== '') push(`${'#'.repeat(part.metadata?.level ?? 1)} ${text}`);
          appendBlocks(blocks, [...notesIn(part.children ?? [])]);
          break;
        }
        case 'list':
          push(listItemText(part), true);
          break;
        case 'table':
          push(tableText(part.children ?? []));
          appendBlocks(blocks, [...notesIn(part.children ?? [])]);
          break;
        case 'code':
          push(part.metadata?.math ? (part.text ?? '') : `\`\`\`\n${part.text ?? ''}\n\`\`\``);
          break;
        default:
          appendBlocks(blocks, part.children ?? []);
      }
    }
    // 脚注とスライドの発表者ノートは、付いているまとまりのすぐ後ろに置く
    for (const node of Array.isArray(part) ? part : [part]) appendBlocks(blocks, node.notes ?? []);
  }
}

/** 見出しと表は中の文字だけを 1 つにまとめる（lineOf）ので、その文字に付いた脚注を集める */
function* notesIn(nodes: readonly Node[]): Generator<Node> {
  for (const node of nodes) {
    yield* node.notes ?? [];
    yield* notesIn(node.children ?? []);
  }
}

const isInline = (node: Node) =>
  node.type === 'text' ||
  node.type === 'break' ||
  node.type === 'image' ||
  (node.type === 'code' && node.metadata?.math === 'inline');

/** となり合う文字・改行・画像を 1 つの配列にまとめ、ほかの節点は 1 つずつ返す */
function* splitRuns(nodes: readonly Node[]): Generator<Node[] | Node> {
  let run: Node[] = [];
  for (const node of nodes) {
    if (isInline(node)) {
      run.push(node);
      continue;
    }
    if (run.length > 0) yield run;
    run = [];
    yield node;
  }
  if (run.length > 0) yield run;
}

/** 続いた文字を 1 つにつなぐ。書式で分かれた文字の間には何もはさまず、同じ行き先のリンクは 1 つにまとめる */
function textOfRun(run: readonly Node[]): string {
  let out = '';
  let url: string | null = null;
  let label = '';
  const closeLink = () => {
    if (url !== null) out += label === url || label.trim() === '' ? label : `[${label}](${url})`;
    label = '';
  };
  for (const node of run) {
    const next = linkUrl(node);
    if (next !== url) {
      closeLink();
      url = next;
    }
    if (url === null) out += inlineText(node);
    else label += inlineText(node);
  }
  closeLink();
  return trimLines(out).join('\n');
}

function inlineText(node: Node): string {
  switch (node.type) {
    case 'break':
      // 改ページの位置の記録は、文字の区切りではない
      return node.metadata?.breakType === 'lastRenderedPage' ? '' : '\n';
    case 'image': {
      // 画像そのもの（data: の埋め込みも）は残さず、説明だけを文字にする
      const words = [node.metadata?.altText, node.metadata?.caption].filter(Boolean);
      return words.length === 0 ? '' : ` ${words.join(' ')} `;
    }
    default:
      return node.text ?? '';
  }
}

/** 開ける行き先（Web とメール）だけを返す。文書の中へのリンクとデータの URL は、文字だけを残す */
function linkUrl(node: Node): string | null {
  if (node.type !== 'text') return null;
  const url = node.metadata?.link ?? '';
  return /^(?:https?|mailto):/i.test(url) ? url : null;
}

const trimLines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

const oneLine = (text: string) => trimLines(text).join(' ');

/** 節点の中の文字を、入れ子のリストや表の形を付けずに 1 行にする。見出しと表のセルに使う */
function lineOf(nodes: readonly Node[]): string {
  const parts: string[] = [];
  for (const part of splitRuns(nodes)) {
    if (Array.isArray(part)) parts.push(oneLine(textOfRun(part)));
    else if (part.type === 'code') parts.push(oneLine(part.text ?? ''));
    else parts.push(lineOf(part.children ?? []));
  }
  return parts.filter((part) => part !== '').join(' ');
}

/** リストの項目。2 行目からと中の段落は、項目の文字の位置まで字下げする */
function listItemText(node: Node & { type: 'list' }): string {
  const { listType, indentation = 0, itemIndex = 0, marker } = node.metadata ?? {};
  const indent = '  '.repeat(indentation);
  const blocks: Block[] = [];
  appendBlocks(blocks, node.children ?? []);
  const lines = blocks.flatMap((block) => block.text.split('\n'));
  if (lines.length === 0) return '';
  const mark = listType === 'ordered' ? (marker ?? `${itemIndex + 1}.`) : '-';
  return `${indent}${mark} ${lines.join(`\n${indent}  `)}`;
}

/** HTML の colspan の上限（HTML の決まりと同じ） */
const COLSPAN_MAX = 1000;

/**
 * 表を | で区切った行にする。文字のない行と列は出さず、結合したセルは左上に 1 度だけ書く。セルの中の | は、書いたとおりに探せるよう逃がさない。
 * 1 行目を見出しの行とみなす。2 行目からは、右の空のセルを省く
 */
function tableText(nodes: readonly Node[]): string {
  const rows: Map<number, string>[] = [];
  const used = new Set<number>();
  /** 上の行から縦に結合したセルが、列ごとに、どの行の手前まで続くか */
  const occupied = new Map<number, number>();
  let y = 0;
  for (const row of nodes) {
    if (row.type !== 'row') continue;
    const cells = new Map<number, string>();
    let x = 0;
    for (const cell of row.children ?? []) {
      if (cell.type !== 'cell') continue;
      const { col, colSpan = 1, rowSpan = 1 } = cell.metadata ?? {};
      // HTML の表は列の番号を持たないので、上から続くセルをよけて、次の空いた列に置く
      if (col === undefined) while ((occupied.get(x) ?? 0) > y) x++;
      else x = col;
      const end = x + Math.min(colSpan, COLSPAN_MAX);
      if (rowSpan > 1) for (let at = x; at < end; at++) occupied.set(at, y + rowSpan);
      const text = lineOf(cell.children ?? []);
      if (text !== '') {
        cells.set(x, text);
        used.add(x);
      }
      x = end;
    }
    if (cells.size > 0) rows.push(cells);
    y++;
  }
  const columns = [...used].toSorted((a, b) => a - b);
  return rows
    .map((cells, i) => {
      const values = columns.map((column) => cells.get(column) ?? '');
      if (i === 0) return `${rowText(values)}\n${rowText(values.map(() => '---'))}`;
      while (values.at(-1) === '') values.pop();
      return rowText(values);
    })
    .join('\n');
}

const rowText = (values: readonly string[]) => `| ${values.join(' | ')} |`;
