import { type BodyRange, lineAround } from './markup.js';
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

/**
 * 「# B」の形の見出しで始まるか。ほかの行（「B」の次の行に「===」を引く見出しも）は、すぐ上が空行でなければ、上の段落の続きになる。
 * 全角の空白は、Markdown では文字なので \s を使わない
 */
const startsWithHeading = (text: string) => /^ {0,3}#{1,6}(?:[ \t\n]|$)/.test(text);

/** above のすぐ下に follows を置くときに、つながらないよう間に足す空行 */
const gapAbove = (above: string, follows: string) =>
  follows !== '' && !startsWithHeading(follows) && /[^ \t\n][ \t]*\n$/.test(above) ? '\n' : '';

/** 終わりに並ぶ改行の始まり。正規表現の /\n+$/ は、途中に長く並ぶ改行で、長さの 2 乗の時間がかかる */
function endOfText(text: string): number {
  let at = text.length;
  while (text[at - 1] === '\n') at--;
  return at;
}

/**
 * 節をまるごと newText に替える。範囲の外の文字は、替える見出しと次の見出しの字下げのほかは変えない。
 * 字下げは、リストの項目の続きや字下げのコードになって見出しが消えることがあるので除く。
 * 前後の行とつながって見出しや段落が崩れるところには、空行を足す
 */
function replaceSection(body: string, section: BodyRange, newText: string): EditedBody {
  const text = newText.slice(0, endOfText(newText));
  const next = body.slice(section.end);
  const above = body.slice(0, lineAround(body, section.start).start);
  const before = above + gapAbove(above, text || next);
  const start = before.length;
  // 空なら節を消す。前後の空行が重ならないよう、節のあとの空行も消す
  if (text === '') return { body: before + next, changed: { start, end: start } };

  // 節と次の見出しの間の空行は、そのまま残す。なければ足す（HTML のブロックは空行まで続くので、次の見出しものみ込む）
  const old = body.slice(
    section.start,
    next === '' ? section.end : lineAround(body, section.end).start,
  );
  const blank = old.slice(endOfText(old));
  return {
    body: before + text + (next === '' ? blank : blank.padEnd(2, '\n')) + next,
    changed: { start, end: start + text.length },
  };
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
  if (after.length * 6 + 2 <= limit) return false;
  const size = jsonBytes(after);
  return size > limit && size > jsonBytes(before);
}

/** JSON の文字列にしたときのバイト数。中核の型には TextEncoder がないので、UTF-8 のバイトを %XX（1 バイトずつ）に直して数える */
const jsonBytes = (text: string) =>
  encodeURIComponent(JSON.stringify(text)).replace(/%../g, '-').length;
