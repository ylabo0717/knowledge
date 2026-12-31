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

/** at を含む行の始まり */
const lineStart = (body: string, at: number) => (at === 0 ? 0 : body.lastIndexOf('\n', at - 1) + 1);

/** 「# B」の形の見出しで始まるか。ほかの行（「B」の次の行に「===」を引く見出しも）は、すぐ上が空行でなければ、上の段落の続きになる */
const startsWithHeading = (text: string) => /^ {0,3}#{1,6}(?:\s|$)/.test(text);

/** above のすぐ下に follows を置くときに、つながらないよう間に足す空行 */
const gapAbove = (above: string, follows: string) =>
  follows !== '' && !startsWithHeading(follows) && /\S[ \t]*\n$/.test(above) ? '\n' : '';

/** 節をまるごと newText に替える。範囲の外の文字は変えず、前後の行とつながって見出しや段落が崩れるところにだけ、空行を足す */
function replaceSection(body: string, section: BodyRange, newText: string): EditedBody {
  const text = newText.replace(/\n+$/, '');
  const next = body.slice(section.end < body.length ? lineStart(body, section.end) : section.end);
  const line = lineStart(body, section.start);
  const prefix = body.slice(line, section.start);
  const above = body.slice(0, line);

  // 空なら節を消す。前後の空行が重ならないよう、節のあとの空行も消す。見出しの字下げも、次の行に付かないよう消す
  if (text === '') {
    const kept = prefix.trim() === '' ? above : body.slice(0, section.start);
    const before = kept + gapAbove(kept, next);
    return { body: before + next, changed: { start: before.length, end: before.length } };
  }

  const before = above + gapAbove(above, prefix + text) + prefix;
  // 節と次の見出しの間の空行は、そのまま残す。なければ足す（HTML のブロックは空行まで続くので、次の見出しものみ込む）
  const blank = /\n*$/.exec(body.slice(section.start, body.length - next.length))?.[0] ?? '';
  return {
    body: before + text + (next === '' ? blank : blank.padEnd(2, '\n')) + next,
    changed: { start: before.length, end: before.length + text.length },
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
