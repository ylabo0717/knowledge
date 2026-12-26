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
 * cells は行ごとのセルの値（どの行も同じ列数で、2 行 2 列以上）と、文字のうち表にする部分の終わり（end。末尾の改行は含めない）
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

/**
 * 貼り付けた文字（text/plain）を、タブで区切ったセルの範囲として読む。値（「0012」「1,200」、空のセル）は文字のまま保つ。
 * 表の HTML（text/html の <table>）を一緒に運んだときだけ表計算ソフトや Web の表からのコピーとみなし、ログやコードのタブは表にしない
 */
export function parseCellRange(text: string, html: string): CellRange {
  if (!/<table[\s>]/i.test(html)) return notCells('not-sheet');
  const body = text.replace(/(?:\r?\n)+$/, '');
  const rows = body.split(/\r?\n/).map((line) => line.split('\t'));
  if (rows.some((row) => row.some(opensQuotedCell))) return notCells('multiline-cell');
  const columns = rows[0]?.length ?? 0;
  if (rows.some((row) => row.length !== columns)) return notCells('ragged');
  if (columns < 2) return notCells('single-column');
  if (rows.length < 2) return notCells('single-row');
  return { kind: 'cells', rows, end: body.length };
}

/**
 * セルの範囲を GFM の表の Markdown にする。header なら 1 行目を見出しに、そうでなければ見出しの行を空にしてすべての行を本文にする。
 * セルの | は列の区切りにならないよう \| に逃がす。| の直前の \ は、そのままだと | を逃がす印と読まれて | が列の区切りに戻るので、
 * 1 つずつ \\ に重ねて文字のまま残す。\ の続きの途中から読み始めない（(?<!\\)）ので、\ だけが長く続くセルでも手間は長さに比例する
 */
export function tableMarkdown(rows: readonly (readonly string[])[], header: boolean): string {
  const blank = (rows[0] ?? []).map(() => '');
  const line = (cells: readonly string[]) =>
    `| ${cells.map((cell) => cell.replace(/(?<!\\)(\\*)\|/g, '$1$1\\|')).join(' | ')} |`;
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
