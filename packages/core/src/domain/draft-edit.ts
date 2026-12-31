import { type NoteHeading, sectionRange } from './note.js';

/** 下書きの一部の書き換え。oldText を省くと heading の節をまるごと、あれば（heading の節か本文の中の）その文だけを newText にする */
export type DraftEdit =
  | { heading: string; oldText?: undefined; newText: string }
  | { heading?: string | undefined; oldText: string; newText: string };

/** 書き換えた本文と、その中で newText になった範囲 */
export interface EditedBody {
  body: string;
  changed: { start: number; end: number };
}

export type DraftEditRefusal = 'heading_not_found' | 'text_not_found' | 'text_not_unique';

/** oldText がある場所。範囲に 1 か所だけでなければ、どれを直すのかを選ばずに断る（重なった一致も 2 か所と数える） */
function onlyMatch(
  body: string,
  range: { start: number; end: number },
  oldText: string,
): number | DraftEditRefusal {
  const text = body.slice(range.start, range.end);
  const first = text.indexOf(oldText);
  if (first < 0) return 'text_not_found';
  return text.indexOf(oldText, first + 1) < 0 ? range.start + first : 'text_not_unique';
}

/** 節をまるごと替える範囲の終わり。次の見出しの行の始まりから、その前の空行を除いた所まで。残さないと、次の見出しが newText の行につながって見出しでなくなる */
function endOfContent(body: string, { start, end }: { start: number; end: number }): number {
  let at = end < body.length ? body.lastIndexOf('\n', end - 1) + 1 : end;
  while (at > start && body[at - 1] === '\n') at--;
  return at;
}

/**
 * 本文の決めた範囲だけを newText にする。範囲の外は 1 文字も変えない。
 * headings は、この body から取り出したもの（別の版の見出しを渡すと、ほかの段落を書き換えてしまう）
 */
export function editBody(
  body: string,
  headings: NoteHeading[],
  { heading, oldText, newText }: DraftEdit,
): EditedBody | DraftEditRefusal {
  const range =
    heading === undefined
      ? { start: 0, end: body.length }
      : sectionRange({ body, headings }, heading);
  if (range === null) return 'heading_not_found';

  let { start, end } = range;
  let text = newText;
  if (oldText === undefined) {
    text = newText.replace(/\n+$/, '');
    // 空なら節を消す。前後の空行が重ならないよう、節のあとの空行も消す
    if (text !== '') end = endOfContent(body, range);
  } else {
    const at = onlyMatch(body, range, oldText);
    if (typeof at === 'string') return at;
    start = at;
    end = at + oldText.length;
  }
  return {
    body: body.slice(0, start) + text + body.slice(end),
    changed: { start, end: start + text.length },
  };
}
