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

export type DraftEditRefusal =
  'heading_not_found' | 'text_not_found' | 'text_not_unique' | 'body_too_large';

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

/**
 * 編集で大きくなった本文の上限（JSON の文字列にしたときのバイト数）。書く画面の自動保存は本文の全文を 1 MiB までの要求で送るので、
 * それを超える本文にすると、画面では何も保存できなくなる。題やタグの分を残して、少し小さくする
 */
export const EDITED_BODY_MAX_BYTES = 1000 * 1024;

/** UTF-8 のバイト数。中核の型には TextEncoder がないので、%XX（1 バイトずつ）に直して数える */
const sentBytes = (body: string) =>
  encodeURIComponent(JSON.stringify(body)).replace(/%../g, '-').length;

/** 節をまるごと替える範囲の終わり。次の見出しの行の始まりから、その前の空行を除いた所まで。空行を残さないと、次の見出しが newText の行につながる */
function endOfContent(body: string, { start, end }: { start: number; end: number }): number {
  let at = end < body.length ? body.lastIndexOf('\n', end - 1) + 1 : end;
  while (at > start && body[at - 1] === '\n') at--;
  return at;
}

/** 「B」の次の行に「===」を引く見出し。すぐ上の行が空行でなければ、その行ともつながって 1 つの見出しになる */
const joinsLineAbove = (text: string) => !/^\s*#/.test(text);

/** 節をまるごと text に替える。範囲の外の文字は変えず、前後の行とつながって見出しや段落が崩れるところにだけ、空行を足す */
function replaceSection(
  body: string,
  section: { start: number; end: number },
  newText: string,
): EditedBody {
  const text = newText.replace(/\n+$/, '');
  const next = body.slice(section.end);
  let before = body.slice(0, section.start);
  // 空なら節を消す。前後の空行が重ならないよう、節のあとの空行も消す
  let after = text === '' ? next : body.slice(endOfContent(body, section));
  const follows = text === '' ? next : text;
  if (follows !== '' && joinsLineAbove(follows) && /[^\n]\n$/.test(before)) before += '\n';
  if (text !== '' && next !== '' && joinsLineAbove(next) && !after.startsWith('\n\n')) {
    after = `\n${after}`;
  }
  const start = before.length;
  return { body: before + text + after, changed: { start, end: start + text.length } };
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

  let edited: EditedBody;
  if (oldText === undefined) {
    edited = replaceSection(body, range, newText);
  } else {
    const start = onlyMatch(body, range, oldText);
    if (typeof start === 'string') return start;
    edited = {
      body: body.slice(0, start) + newText + body.slice(start + oldText.length),
      changed: { start, end: start + newText.length },
    };
  }
  const tooLarge =
    edited.body.length > body.length && sentBytes(edited.body) > EDITED_BODY_MAX_BYTES;
  return tooLarge ? 'body_too_large' : edited;
}
