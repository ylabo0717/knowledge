import { SPLITS_LINES, splitLines, textNodes, unwrapText } from './cell-lines';

/**
 * 書く画面に文字を貼り付けたときの判定。副作用は持たず、クリップボードの中身から決めるだけ。
 * エディターの状態を見て変更を作るのは lib/paste-commands.ts、ファイルの貼り付けは lib/file-paste.ts
 */

/** セルの範囲を表にしないわけ */
export type NotCellsReason =
  /** 表の HTML を運んでいない。ログ・コード・テキストファイルからのコピーと、書式なし貼り付け（ブラウザーが HTML を渡さない） */
  | 'not-sheet'
  /** 改行を含むセルがある（Excel は " で囲んで運ぶ）。行の区切りと見分けられない */
  | 'multiline-cell'
  /** 行によって列の数が違う */
  | 'ragged'
  | 'single-column'
  | 'single-row';

/**
 * 表計算ソフト（Excel など）や Web の表からコピーした範囲を読んだ結果。
 * cells は行ごとのセルの Markdown（どの行も同じ列数で、2 行 2 列以上）と、文字のうち表にする部分の終わり（end。末尾の改行は含めない）
 */
export type CellRange =
  { kind: 'cells'; rows: string[][]; end: number } | { kind: 'text'; reason: NotCellsReason };

const notCells = (reason: NotCellsReason): CellRange => ({ kind: 'text', reason });

/**
 * " で始まり、" の数が奇数のセル。Excel や Google スプレッドシートは、改行を含むセルを " で囲み、中の " を 2 つ重ねて運ぶので、
 * 行で区切ると、そのセルの 1 行目はこの形になる。改行を含まないセルは囲まずに運ぶ
 */
const opensQuotedCell = (cell: string) =>
  cell.startsWith('"') && (cell.match(/"/g)?.length ?? 0) % 2 === 1;

/** URL などをコードで囲む前に | と改行を分け、セル区切りの処理にコード内のバックスラッシュを巻き込まない。 */
export function pastedValue(value: string): string {
  return value.replace(/[^|\r\n]+/g, literal);
}

// 見本に囲みの記号が含まれていても、途中でコードを閉じないようにする。
function backticks(value: string, minimum: number) {
  let size = minimum;
  for (const [ticks] of value.matchAll(/`+/g)) size = Math.max(size, ticks.length + 1);
  return '`'.repeat(size);
}

export function pastedCode(text: string): string {
  const fence = backticks(text, 3);
  return `${fence}\n${text}\n${fence}`;
}

function literal(value: string): string {
  // URL は記号を逃がしても自動リンクになる。
  if (/https?:\/\/|www\.|@|#\d/i.test(value)) {
    const fence = backticks(value, 1);
    return `${fence} ${value} ${fence}`;
  }
  return value.replace(/[\\`*_~$&<>[\]]/g, '\\$&');
}

// HTML の折り返しと改行しない空白は、画面に見えるとおりにする。字下げをセルの端で取り除けるように、前後の空白は URL などのコードの外に残す。
const webValue = (text: string) =>
  unwrapText(text)
    .replace(/(?<![ \t\r\n])[ \t]*[\r\n][ \t\r\n]*|\t+/g, ' ')
    .replaceAll('\u00a0', ' ')
    .replace(/\S(?:.*\S)?/s, pastedValue);

/** セルの Markdown。行の分かれ目は \n にする */
function cellMarkdown(node: Element): string {
  // 太字など残さない書式の前後をつないでから、番号や URL がリンクにならないようにする。
  let text = '';
  let value = '';
  function visit(parent: Element) {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? '';
      if (!(child instanceof Element)) continue;
      if (child.matches('br,sup,sub,del,s,strike')) {
        value += webValue(text);
        text = '';
        const next = child.localName === 'br' ? '\n' : cellMarkdown(child);
        // 隣り合う取り消し線は 1 つにつなぐ。~ が 4 つ続くと、取り消し線と読まれない
        value =
          next.startsWith('~~') && value.endsWith('~~')
            ? value.slice(0, -2) + next.slice(2)
            : value + next;
      } else {
        visit(child);
      }
    }
  }
  visit(node);
  value += webValue(text);
  switch (node.localName) {
    case 'sup':
      return /^\d$/.test(value) ? `^${value}` : `^(${value})`;
    case 'sub':
      return `\\_(${value})`;
    case 'del':
    case 's':
    case 'strike': {
      const word = value.trim();
      if (!word) return value;
      const start = value.indexOf(word);
      return `${value.slice(0, start)}~~${word}~~${value.slice(start + word.length)}`;
    }
    default:
      return value;
  }
}

/** 一緒に届いた文字だけでは、値かセルの位置が失われる書き方 */
const LOSES_VALUE = /<(?:br|sup|sub|del|strike|s)\b|(?:row|col)span\s*=/i;

/**
 * 一緒に届いた文字だけでは意味が失われるか、セルの中で行が分かれる表は、文字と照合してからセルの区切りと書式を補う。
 * セルの中の行は \n で分ける（<br> では、文字で書いた <br> と見分けられない）。行と列の数は確かめない
 */
export function webRows(text: string, html: string): string[][] | null {
  if (html.length > 2_000_000 || !(LOSES_VALUE.test(html) || SPLITS_LINES.test(html))) return null;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const table = body.querySelector('table');
  if (
    !table ||
    body.querySelectorAll('*').length > 20_000 ||
    body.querySelectorAll('table').length !== 1 ||
    table.querySelector('caption,script,style,[hidden]')
  )
    return null;
  const squash = (s: string) => s.replace(/\s/g, '');
  if (squash(table.textContent) !== squash(text)) return null;
  // 続く空白は、画面では 1 つに見えるが、値の空白をそのまま書くソフトもある。一緒に届いた文字に続く空白がなければ、1 つにする
  if (!text.includes('  ')) {
    for (const node of textNodes(table)) node.data = node.data.replace(/ {2,}/g, ' ');
  }
  const source = Array.from(table.rows);
  const rows: string[][] = source.map(() => []);
  let budget = 2_000_000;
  let left = 20_000;
  for (const [index, row] of source.entries()) {
    const current = rows[index];
    if (!current) return null;
    let column = 0;
    for (const cell of row.cells) {
      while (current[column] !== undefined) column++;
      splitLines(cell);
      const value = cellMarkdown(cell)
        .trim()
        .split('\n')
        .map((line) => line.trim())
        .join('\n');
      const end = Math.min(rows.length, index + (cell.rowSpan || rows.length));
      for (let i = index; i < end; i++) {
        const target = rows[i];
        if (!target || budget < value.length || left < cell.colSpan) return null;
        budget -= value.length;
        left -= cell.colSpan;
        for (let j = 0; j < cell.colSpan; j++) {
          if (target[column + j] !== undefined) return null;
          target[column + j] = j === 0 ? value : '';
        }
      }
      column += cell.colSpan;
    }
  }
  const width = rows[0]?.length ?? 0;
  return width > 0 &&
    rows.every((row) => row.length === width && Array.from(row).every((cell) => cell !== undefined))
    ? rows
    : null;
}

/**
 * 貼り付けた文字（text/plain）を、タブで区切ったセルの範囲として読む。値（「0012」「1,200」、空のセル）は文字のまま保つ。
 * 表の HTML（text/html の <table>）を一緒に運んだときだけ表計算ソフトや Web の表からのコピーとみなし、ログやコードのタブは表にしない
 */
export function parseCellRange(text: string, html: string): CellRange {
  if (!/<table[\s>]/i.test(html)) return notCells('not-sheet');
  const body = text.replace(/(?:\r?\n)+$/, '');
  const web = webRows(body, html);
  if (web && (web[0]?.length ?? 0) > 1) {
    if (web.length > 1 && LOSES_VALUE.test(html)) {
      const rows = web.map((row) => row.map((cell) => cell.replaceAll('\n', '<br>')));
      return { kind: 'cells', rows, end: body.length };
    }
    // 文字では行の区切りと見分けられない。ほかに失われるものがなければ、リンクと太字も残る書式つきの変換で表にする
    if (web.some((row) => row.some((cell) => cell.includes('\n'))))
      return notCells('multiline-cell');
  }
  const rows = body.split(/\r?\n/).map((line) => line.split('\t'));
  if (rows.some((row) => row.some(opensQuotedCell))) return notCells('multiline-cell');
  const columns = rows[0]?.length ?? 0;
  if (rows.some((row) => row.length !== columns)) return notCells('ragged');
  if (columns < 2) return notCells('single-column');
  if (rows.length < 2) return notCells('single-row');
  return { kind: 'cells', rows: rows.map((row) => row.map(pastedValue)), end: body.length };
}

/**
 * セルの範囲を GFM の表の Markdown にする。header なら 1 行目を見出しに、そうでなければ見出しの行を空にしてすべての行を本文にする。
 * セルの | は列の区切りにならないよう \| に逃がす。
 */
export function tableMarkdown(rows: readonly (readonly string[])[], header: boolean): string {
  const blank = (rows[0] ?? []).map(() => '');
  const line = (cells: readonly string[]) =>
    `| ${cells.map((cell) => cell.replaceAll('|', '\\|')).join(' | ')} |`;
  const [head = blank, ...body] = header ? rows : [blank, ...rows];
  return [line(head), line(blank.map(() => '---')), ...body.map(line)].join('\n');
}

/** 貼り付けた文字が 1 つの http(s) の URL だけなら、前後の空白と改行を除いた URL。そうでなければ null */
export function pastedUrl(text: string): string | null {
  const url = text.trim();
  return /\s/.test(url) || !/^https?:\/\//i.test(url) || !URL.canParse(url) ? null : url;
}

/** 括弧が対になっているか */
function balanced(text: string): boolean {
  let depth = 0;
  for (const char of text) {
    if (char === '(') depth++;
    if (char === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

/** URL を Markdown のリンク先に書く形にする。対になっていない括弧があれば、リンクを閉じないよう \ で逃がす */
export const linkDestination = (url: string) =>
  balanced(url) ? url : url.replace(/[()]/g, '\\$&');

/**
 * 書式なし貼り付けのキー（Ctrl+Shift+V。macOS は Cmd+Shift+V か Cmd+Option+Shift+V）か。
 * 貼り付けのイベントはどのキーで貼ったかを持たないので、直前のキーで見分ける
 */
export const plainPasteKey = (
  event: Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
) =>
  (event.code === 'KeyV' || event.key.toLowerCase() === 'v') &&
  (event.ctrlKey || event.metaKey) &&
  event.shiftKey;
