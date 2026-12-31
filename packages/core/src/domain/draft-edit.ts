import type { BodyRange } from './markup.js';
import { type NoteHeading, sectionRange } from './note.js';

/** 下書きの一部の書き換え。oldText を省くと heading の節をまるごと、あれば（heading の節か本文の中の）その文だけを newText にする */
export type DraftEdit =
  | { heading: string; oldText?: undefined; newText: string }
  | { heading?: string | undefined; oldText: string; newText: string };

/** 書き換えた本文と、その中で newText になった範囲 */
export interface EditedBody {
  body: string;
  changed: BodyRange;
}

export type DraftEditRefusal = 'heading_not_found' | 'text_not_found' | 'text_not_unique';

/** oldText がある場所。範囲に 1 か所だけでなければ、どれを直すのかを選ばずに断る（重なった一致も 2 か所と数える） */
function onlyMatch(body: string, range: BodyRange, oldText: string): number | DraftEditRefusal {
  const text = body.slice(range.start, range.end);
  const first = text.indexOf(oldText);
  if (first < 0) return 'text_not_found';
  return text.indexOf(oldText, first + 1) < 0 ? range.start + first : 'text_not_unique';
}

/** 節をまるごと替える範囲の終わり。次の見出しの行の始まりから、その前の空行を除いた所まで。空行を残さないと、次の見出しが newText の行につながる */
function endOfContent(body: string, { start, end }: BodyRange): number {
  let at = end < body.length ? body.lastIndexOf('\n', end - 1) + 1 : end;
  while (at > start && body[at - 1] === '\n') at--;
  return at;
}

/** 「B」の次の行に「===」を引く見出し。すぐ上の行が空行でなければ、その行ともつながって 1 つの見出しになる */
const joinsLineAbove = (text: string) => !/^\s*#/.test(text);

/** 節をまるごと newText に替える。範囲の外の文字は変えず、前後の行とつながって見出しや段落が崩れるところにだけ、空行を足す */
function replaceSection(body: string, section: BodyRange, newText: string): EditedBody {
  const text = newText.replace(/\n+$/, '');
  const next = body.slice(section.end);
  const above = body.slice(0, section.start);
  const follows = text || next;
  const joins = follows !== '' && joinsLineAbove(follows) && /[^\n]\n$/.test(above);
  const before = joins ? `${above}\n` : above;
  const start = before.length;
  // 空なら節を消す。前後の空行が重ならないよう、節のあとの空行も消す
  if (text === '') return { body: before + next, changed: { start, end: start } };
  const rest = body.slice(endOfContent(body, section));
  const gap = next !== '' && joinsLineAbove(next) && !rest.startsWith('\n\n') ? '\n' : '';
  return { body: before + text + gap + rest, changed: { start, end: start + text.length } };
}

/**
 * 本文の決めた範囲だけを newText にする。範囲の外の行は変えない。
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

  if (oldText === undefined) return replaceSection(body, range, newText);
  const start = onlyMatch(body, range, oldText);
  if (typeof start === 'string') return start;
  return {
    body: body.slice(0, start) + newText + body.slice(start + oldText.length),
    changed: { start, end: start + newText.length },
  };
}

/** API が受け取る JSON の要求の上限（バイト数）。添付ファイルのアップロードは別 */
export const REQUEST_MAX_BYTES = 1024 * 1024;

/** 書く画面の自動保存は、本文の全文に題とタグなどを添えて送る。添える分として空けておく大きさ */
const REST_OF_REQUEST_BYTES = 24 * 1024;

/**
 * 書き換えると、書く画面の自動保存で送れない長さになるか。そうなると、画面では何も保存できなくなる。
 * すでに長い本文を短くするのは止めない
 */
export function growsTooLarge(before: string, after: string): boolean {
  const limit = REQUEST_MAX_BYTES - REST_OF_REQUEST_BYTES;
  // 1 文字は JSON で 6 バイトまでなので、短ければ数えなくてよい
  if (after.length <= before.length || after.length * 6 + 2 <= limit) return false;
  // 中核の型には TextEncoder がないので、UTF-8 のバイトを %XX（1 バイトずつ）に直して数える
  return encodeURIComponent(JSON.stringify(after)).replace(/%../g, '-').length > limit;
}
