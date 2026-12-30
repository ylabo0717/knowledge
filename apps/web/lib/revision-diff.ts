import { tagKey } from '@knowledge/contract';
import type { DiffLine, Note } from './api';

/** 変更履歴は表記の変更も示す。フォローから外れるのは、同じタグを残さなかったときだけ。 */
export function losesTag(before: string[], after: string[]) {
  const kept = new Set(after.map(tagKey));
  return before.some((tag) => !kept.has(tagKey(tag)));
}

/** 同じ分の改訂もあるため、分までの表示に直す前の公開日時で比べる。 */
export function republished({
  firstPublishedAt,
  updatedAt,
}: Pick<Note, 'firstPublishedAt' | 'updatedAt'>) {
  return firstPublishedAt !== updatedAt;
}

export function changedTags(before: string[], after: string[]) {
  return {
    added: after.filter((tag) => !before.includes(tag)),
    removed: before.filter((tag) => !after.includes(tag)),
  };
}

/** 版の全文の画面での、行ごとの差分（GET /notes/{id}/revisions/{number}?diff=）の見せ方 */

/** 差分の 1 行に、比べた版（before）とこの版（after）での行番号を付けたもの。消した行に after はなく、足した行に before はない */
export interface NumberedLine extends DiffLine {
  before: number | null;
  after: number | null;
}

/** 出す順に並べた差分の 1 項目。fold は変わった行から離れた、変わっていない行のひとまとまりで、畳んで出す */
export type DiffBlock =
  { kind: 'line'; line: NumberedLine } | { kind: 'fold'; lines: NumberedLine[] };

/** 変わった行の前後に、畳まずに出す変わっていない行の数 */
const CONTEXT = 3;
/** これより少ない行は畳まない。1 行を畳んでも、畳んだまとまりの表示が 1 行を使うので短くならない */
const FOLD_MIN = 2;

/**
 * 行番号を付け、変わった行の前後 CONTEXT 行より離れた変わっていない行の続きを、ひとまとまりに畳む。
 * 本文が変わっていなければ（題だけ変えた版）すべてを 1 つに畳む
 */
export function foldDiff(lines: DiffLine[]): DiffBlock[] {
  let before = 0;
  let after = 0;
  const numbered = lines.map(
    (line): NumberedLine => ({
      ...line,
      before: line.op === 'insert' ? null : ++before,
      after: line.op === 'delete' ? null : ++after,
    }),
  );

  const shown = numbered.map(() => false);
  numbered.forEach((line, i) => {
    if (line.op === 'equal') return;
    shown.fill(true, Math.max(0, i - CONTEXT), i + CONTEXT + 1);
  });

  const blocks: DiffBlock[] = [];
  let hidden: NumberedLine[] = [];
  const flushHidden = () => {
    if (hidden.length >= FOLD_MIN) blocks.push({ kind: 'fold', lines: hidden });
    else for (const line of hidden) blocks.push({ kind: 'line', line });
    hidden = [];
  };
  numbered.forEach((line, i) => {
    if (!shown[i]) {
      hidden.push(line);
      return;
    }
    flushHidden();
    blocks.push({ kind: 'line', line });
  });
  flushHidden();
  return blocks;
}

/** 最初の版の差分。比べる版がないので、空の本文からすべての行を足したものにする（API が数える足した文字数と同じ見方） */
export function addedLines(markdown: string): DiffLine[] {
  return markdown === '' ? [] : markdown.split('\n').map((text) => ({ op: 'insert', text }));
}

/** 行の差分では違いが分からないもの。figure は画像、table は表、attachment は添付ファイル（/files/ へのリンク） */
export type UnlinedKind = 'figure' | 'table' | 'attachment';

/*
 * 本文の 1 行はとても長いこともあり、判定は画面のサーバーで同期に走るので、どの正規表現も行の長さに比例する手間で終わる形にする。
 * 並んだ繰り返しが同じ文字を取り合わない（取り合うと、失敗するまでに分け方をすべて試す）ようにし、
 * 失敗した探し始めの位置から読む範囲が次の探し始めの位置を越えないようにする。
 * 画像のラベルは、エスケープした文字（貼り付けたファイル名の [ ] \。file-paste.ts）を含め、エスケープしていない [ か ] で止まる。
 * 画像の URL とタイトルは ( か ) で止まる。次の画像の始まり（](）は必ず ( を含むので、] を含む URL やタイトルも読めて、括弧を含む URL とタイトルは取りこぼす（外の画像なら案内が出ず、/files/ の画像なら添付と案内する）
 */
const IMAGE = /!\[(?:\\.|[^\\[\]])*\]\([^()]*\)/;
const IMAGES = new RegExp(IMAGE.source, 'g');
const ATTACHMENT = /\]\(\/files\//;
const TABLE_ROW = /^\s*\|/;
/** 表の区切りの行。前後の空白を落とした行と比べる（前後の空白と | のまわりの空白を、並んだ 2 つの繰り返しで取り合わないため） */
const TABLE_DELIMITER = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?$/;

/**
 * 足した行か消した行にある、図・表・添付の種類（図・表・添付の順）。表は行ごとに比べても表の見た目の違いが分からず、
 * 図と添付は中身が行に出ないので、比べる両方の版を開いて確かめるよう案内するのに使う
 */
export function unlinedChanges(lines: DiffLine[]): UnlinedKind[] {
  const found = new Set<UnlinedKind>();
  for (const { op, text } of lines) {
    if (op === 'equal') continue;
    if (IMAGE.test(text)) found.add('figure');
    if (TABLE_ROW.test(text) || TABLE_DELIMITER.test(text.trim())) found.add('table');
    if (ATTACHMENT.test(text.replaceAll(IMAGES, ''))) found.add('attachment');
  }
  return (['figure', 'table', 'attachment'] as const).filter((kind) => found.has(kind));
}
