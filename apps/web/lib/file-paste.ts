import type { EditorState } from '@codemirror/state';
import { attachmentLabel, IMAGE_MAX_BYTES, MIB, NOTE_TITLE_MAX_LENGTH } from '@knowledge/contract';
import type { Words } from '../i18n/words';
import { blockPadding } from './markdown-commands';
import { insideCell, rowsBelow, spotBelowTable } from './markdown-table';

/**
 * 書く画面にファイルを貼り付けた・落としたときに、何を送るかを決める。
 * 副作用は持たず、送るファイルを返すだけ。送り終えるまで待つ場所は lib/pending-images.ts、API の呼び出しは画面（MarkdownEditor）がつなぐ
 */

/** 送るファイルと画面に出す名前、送り終えるまで待つ場所を見分ける key */
export interface PendingUpload {
  file: File;
  name: string;
  key: string;
}

export interface FilePastePlan {
  uploads: PendingUpload[];
  rejected: { reason: 'empty' | 'tooLarge'; message: string }[];
}

/** 添付できる大きさの上限（MB）を、文言に渡す形にする */
export const attachLimits = (fileMaxMib: number) => ({
  imageMax: IMAGE_MAX_BYTES / MIB,
  fileMax: fileMaxMib,
});

/**
 * 画面に出すファイルの名前を、渡した順に決める。taken（すでに出している名前）や、先に決めた名前と重なれば「（2 つ目）」を付けて見分ける。
 * スマホで撮った写真や貼り付けた画像は、どれも image.jpg や image.png になることがある。
 * 本文には同じ名前の画像をいくつでも並べられるので、番号は前に付けた続きから試す（2 から試し直すと、数の 2 乗の手間になる）
 */
export function distinctNames(
  taken: Iterable<string>,
  t: Words<'BodyEditor'>,
): (name: string) => string {
  const used = new Set(taken);
  const next = new Map<string, number>();
  return (name) => {
    let number = next.get(name) ?? 2;
    let shown = name;
    while (used.has(shown)) shown = t('sameName', { name, number: number++ });
    next.set(name, number);
    used.add(shown);
    return shown;
  };
}

/** 1 つだけ決めるとき */
export const distinctName = (name: string, taken: Iterable<string>, t: Words<'BodyEditor'>) =>
  distinctNames(taken, t)(name);

/**
 * 貼り付けた・落としたファイルから、送るものを選ぶ。ファイルがなければ null で、エディターの既定の動きに任せる。
 * fileMaxMib は画像でないファイルの上限（全体設定）。種類は API が中身で確かめるので、ここではブラウザーが付けた種類で上限（画像とそのほか）を選ぶだけ。
 * shownNames は、本文に入るのを待っている添付の名前
 */
export function planFilePaste(
  files: readonly File[],
  newKey: () => string,
  fileMaxMib: number,
  shownNames: Iterable<string>,
  t: Words<'BodyEditor'>,
): FilePastePlan | null {
  if (files.length === 0) return null;
  const uploads: PendingUpload[] = [];
  const rejected: FilePastePlan['rejected'] = [];
  const distinct = distinctNames(shownNames, t);
  for (const file of files) {
    const name = distinct(file.name);
    const max = file.type.startsWith('image/') ? IMAGE_MAX_BYTES : fileMaxMib * MIB;
    if (file.size === 0) {
      rejected.push({ reason: 'empty', message: t('emptyFile', { name }) });
    } else if (file.size > max) {
      rejected.push({
        reason: 'tooLarge',
        message: t('tooLarge', { name, ...attachLimits(fileMaxMib) }),
      });
    } else {
      uploads.push({ file, name, key: newKey() });
    }
  }
  return { uploads, rejected };
}

/**
 * 貼り付けたものが、ファイルと一緒に文字も運んでいるか。Excel・Word・PowerPoint は文字と一緒にその絵も入れるので、
 * そのときはファイルにせず文字として貼る。Finder などでファイルをコピーすると文字にファイル名が入るので、
 * ファイル名だけの文字は文字と見なさない
 */
export function carriesText(text: string, files: readonly File[]): boolean {
  const names = new Set(files.map((file) => file.name));
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .some((line) => line !== '' && !names.has(line));
}

/** 貼った画像に初めに付く説明（ファイル名から拡張子を除いたもの）。図（図.drawio.svg）は、拡張子の前の .drawio も除く */
export const imageDescription = (filename: string) => filename.replace(/(?:\.drawio)?\.[^.]*$/, '');

/**
 * アップロードしたファイルの Markdown。画像（API が中身で見分けた種類）は拡張子を除いたファイル名を説明にした画像、
 * 動画は本文の中で再生する書き方（画像の書き方で、説明はファイル名）、そのほかはファイル名のリンク
 */
export function attachmentMarkdown({
  filename,
  url,
  contentType,
}: {
  filename: string;
  url: string;
  contentType: string;
}): string {
  if (contentType.startsWith('image/')) {
    return `![${attachmentLabel(imageDescription(filename))}](${url})`;
  }
  const mark = contentType.startsWith('video/') ? '!' : '';
  return `${mark}[${attachmentLabel(filename)}](${url})`;
}

/**
 * 本文の画像を編集して新しい添付にするときのファイル名。もと（url）の名前を引き継ぐ。
 * もとがない（null）か、本文の URL の名前が読めない形なら、新しい名前 fresh にする
 */
export function attachmentFilename(url: string | null, fresh: string): string {
  const name = url?.split('/').at(-1);
  if (name !== undefined) {
    try {
      return decodeURIComponent(name);
    } catch {}
  }
  return fresh;
}

/**
 * HTML のファイルの題（<title> の文字。空白と改行は 1 つにつめる）。ないか、UTF-8 でなく読めなければ null。
 * 題のないノートに HTML を入れたときに、ノートの題にする
 */
export async function htmlTitle(file: Blob): Promise<string | null> {
  const parsed = new DOMParser().parseFromString(await file.text(), 'text/html');
  return parsed.title === '' || parsed.title.includes('\ufffd') ? null : parsed.title;
}

/**
 * 本文に入れた HTML の題を、ノートの題にするならその題。すでに題があれば書き換えないので null。
 * 上限で切って絵文字などが半分だけ残ったら、保存できない文字なので落とす
 */
export function noteTitleFromHtml(current: string, htmlTitle: string): string | null {
  if (current.trim() !== '') return null;
  return htmlTitle.slice(0, NOTE_TITLE_MAX_LENGTH).replace(/[\ud800-\udbff]$/, '');
}

/** ドラッグがファイルを運んでいるか。文字や本文の中の選択を動かすドラッグは、エディターの既定の動きに任せる */
export const carriesFiles = (types: readonly string[]) => types.includes('Files');

/** ファイルを入れる場所（at〜to を置き換える）と、前に足す改行、いくつも入れるときに間に挟む文字 */
export interface FilesTarget {
  at: number;
  to: number;
  prefix: string;
  separator: string;
}

/**
 * 「添付」のボタンで選んだ・貼った・落としたファイルと、描いた図を入れる場所。本文を触っていれば（selection がある）カーソルの場所に、
 * 選んでいた文字を置き換えて入れる。そこが表の行の両端かすぐ次の空の行なら、表の後ろに入れる（spotBelowTable）。
 * まだ触っていなければ、先頭ではなく末尾に入れる。前の段落や表に続かないよう、間に空行ができる分の改行（prefix）を先に足す。
 * いくつも入れるときは 1 行ずつ（引用の中なら > を付けて）並べ、表のセルの中では行が割れないよう空白で並べる（separator）
 */
export function filesTarget(
  state: EditorState,
  selection: { from: number; to: number } | null,
): FilesTarget {
  if (selection !== null) {
    // 行を 3 回クリックすると、行頭の引用の > や字下げから、行の終わりの改行まで選ばれる。
    // 入れたものが引用やリストから外れたり、次の行につながったりしないよう、どちらも残す
    const line = state.doc.lineAt(selection.from);
    const lead = /^[ \t>]*/.exec(line.text)?.[0] ?? '';
    const endsInBreak = state.sliceDoc(selection.from, selection.to).endsWith('\n');
    const to = endsInBreak ? selection.to - 1 : selection.to;
    const from = Math.max(selection.from, Math.min(line.from + lead.length, to));
    const here = { at: from, to, prefix: '' };
    // 途中の行やいくつものセルを選んでいれば、表の後ろへ動かすと残る行が表から外れるので、その場所に入れる
    if (insideCell(state, from, to) || (from < to && rowsBelow(state, from, to))) {
      return { ...here, separator: ' ' };
    }
    // 選んでいた文字を消したあとの本文で決める。表の最後の行を丸ごと選んでいれば、すぐ次の空の行に入れるのと同じになる
    const rest = state.update({ changes: { from, to } }).state;
    const below = spotBelowTable(rest, from);
    if (below !== null && (from === to || below.at === from)) {
      const { at, prefix } = below;
      return {
        at,
        to: Math.max(at, to),
        prefix,
        separator: prefix.slice(prefix.lastIndexOf('\n')),
      };
    }
    if (insideCell(rest, from, from)) return { ...here, separator: ' ' };
    return { ...here, separator: `\n${lead.slice(0, from - line.from)}` };
  }
  const end = state.doc.length;
  return { at: end, to: end, prefix: blockPadding(state, end, end).before, separator: '\n' };
}
