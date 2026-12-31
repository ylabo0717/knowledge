/**
 * 意味検索の埋め込み。公開中の版を節に分け、節ごとに埋め込む文字を作る。
 * このパッケージは外部の製品（DB、検索、ストレージ、認証など）を一切 import しない。
 */

import { type AskedFact, writesFact } from './asked-fact.js';
import { IDENTIFIER_CHARACTER, wholeTermPattern } from './identifier.js';
import type { NoteHeading } from './note.js';
import { nextRetryAt } from './retry.js';
import {
  meetsTimes,
  type TimeCondition,
  timesInFilename,
  timesInLabel,
  timesInText,
  type WrittenTime,
} from './time-condition.js';

/** 埋め込みに使うモデル。リビジョンはモデルの版（Hugging Face のコミットなど）で、変えたら作り直す */
export interface EmbeddingModel {
  name: string;
  revision: string;
  /** 返すベクトルの次元 */
  dimensions: number;
}

/**
 * 意味検索の索引の世代。モデルと、埋め込む文字の作り方（書式と節の分け方）がそろった埋め込みだけを比べられるので、
 * どれかが変われば別の世代として作り直す
 */
export interface EmbeddingGeneration {
  /** 世代を決める文字列。モデルの名前・リビジョン・次元と、書式と節の分け方の版から決まる */
  id: string;
  model: EmbeddingModel;
  /** 埋め込む文字の書式の版（EMBEDDING_INPUT_FORMAT） */
  inputFormat: number;
  /** 節の分け方の版（EMBEDDING_CHUNKING） */
  chunking: number;
}

/**
 * 埋め込む文字の書式の版。プレフィックスや、題・見出しの階層・本文のつなぎ方を変えたら上げる（すべてのノートを作り直す）。
 * プレフィックスは ruri-v3 の決まり（文書に「検索文書: 」、検索語に「検索クエリ: 」を 1 回だけ付ける）
 */
export const EMBEDDING_INPUT_FORMAT = 2;

/** 節の分け方の版。ノートか添付ファイルの分け方や長さの上限を変えたら上げる（どちらもすべて作り直す） */
export const EMBEDDING_CHUNKING = 2;

/** 文書として埋め込む文字の先頭に付けるもの（ruri-v3 の文書のプレフィックス） */
export const EMBEDDING_DOCUMENT_PREFIX = '検索文書: ';

/** 検索語として埋め込む文字の先頭に付けるもの（ruri-v3 の検索語のプレフィックス） */
export const EMBEDDING_QUERY_PREFIX = '検索クエリ: ';

/** 検索語 q を埋め込む文字。プレフィックスを 1 回だけ付ける */
export const embeddingQueryText = (q: string): string => `${EMBEDDING_QUERY_PREFIX}${q}`;

/**
 * 1 つの節に入れる本文の長さの上限（UTF-16 の文字数。題と見出しの階層は数えない）。これより長い節だけを段落の境で分ける。
 * ruri-v3 の分かち書きでおよそ 350〜480 トークン。ほかの長さと比べた結果は .claude/skills/verify-knowledge/features/semantic-index.md の「本物のモデル」
 */
export const EMBEDDING_CHUNK_MAX_LENGTH = 800;

/**
 * 1 つのノートから意味検索の索引に入れる節の数の上限。超えた分は埋め込まず、全文検索だけで見つける。
 * 節の長さの上限まで書いた 160 万文字に当たり、短い節を大量に並べた本文だけが届く
 */
export const EMBEDDING_CHUNKS_MAX = 2000;

/** 意味検索の索引に入れる、公開中の版の 1 つの節 */
export interface EmbeddingChunk {
  /** 節の番号。本文の順に 0 から */
  index: number;
  /** 節の見出しのアンカー（NoteHeading.anchor）。最初の見出しより前の書き出しなら null */
  anchor: string | null;
  /** 埋め込んだ本文の範囲。Markdown の原文の start から end の手前まで（UTF-16 の添字）。見出しの行は含まない */
  start: number;
  end: number;
  /** 埋め込む文字。「検索文書: 」と題、見出しの階層（「 > 」区切り。書き出しにはない）、本文の範囲を改行でつなぐ */
  text: string;
}

/** モデルと、いまの書式と節の分け方の版から、意味検索の索引の世代を決める */
export function embeddingGeneration(model: EmbeddingModel): EmbeddingGeneration {
  return {
    id: `${model.name}@${model.revision}/${model.dimensions}/f${EMBEDDING_INPUT_FORMAT}/c${EMBEDDING_CHUNKING}`,
    model: { ...model },
    inputFormat: EMBEDDING_INPUT_FORMAT,
    chunking: EMBEDDING_CHUNKING,
  };
}

/** 埋め込みに続けて失敗した回数ごとの、次に試すまでの待ち時間（分）。使い切ったら隔離する */
const EMBEDDING_RETRY_MINUTES = [1, 2, 4, 8];

/** 続けて attempts 回失敗したノートの埋め込みを、次に試す時刻。上限まで失敗していれば null（隔離して、もう試さない） */
export const nextEmbeddingAt = (attempts: number, now: Date): Date | null =>
  nextRetryAt(EMBEDDING_RETRY_MINUTES, attempts, now);

/**
 * 続けて attempts 回失敗した添付ファイルの埋め込みを、次に試す時刻。ノートと違って隔離はせず、ノートの待ち時間を使い切ったら 1 日おきに
 * 試し続ける（作り終えていなくても全文検索では見つかり、世代の切り替えも待たせないので、人の再実行を要らなくする）
 */
export const nextAttachmentEmbeddingAt = (attempts: number, now: Date): Date =>
  nextEmbeddingAt(attempts, now) ?? new Date(now.getTime() + 24 * 60 * 60_000);

/** 世代の初期構築（世代を作り始めたときに全文検索の索引にあったノートの埋め込み）の進み具合 */
export interface InitialBuild {
  /** まだ作っていないノートの数。隔離したものは含まない */
  remaining: number;
  /** 隔離したノートの数 */
  quarantined: number;
  /** 全文検索の索引にあるノートの数 */
  indexed: number;
}

/** 初期構築を終えてよいか。ready なら終えてよく、building はまだ残りがあり、tooManyQuarantined は隔離したノートが多すぎる */
export type InitialBuildState = 'building' | 'ready' | 'tooManyQuarantined';

/** 隔離したまま初期構築を終えてよいノートの数。全文検索の索引のノートの 10%（少なくとも 1 件） */
export const embeddingQuarantineLimit = ({ indexed }: Pick<InitialBuild, 'indexed'>): number =>
  Math.max(1, Math.floor(indexed / 10));

/**
 * 初期構築を終えてよいかを決める。隔離したノートは意味検索で見つからないだけで、全文検索では
 * 見つかるので、少しなら欠けたまま使い始める。多ければモデルか設定の間違いを疑い、使い始めない
 */
export function initialBuildState(build: InitialBuild): InitialBuildState {
  if (build.remaining > 0) return 'building';
  return build.quarantined > embeddingQuarantineLimit(build) ? 'tooManyQuarantined' : 'ready';
}

/**
 * 添付ファイルの 1 つの節の長さの上限。PDF とテキストには見出しがなく、ノートと同じ長さでは 1 つの節に別の話が混ざって質問に
 * 当たりにくいので、ノートの節（EMBEDDING_CHUNK_MAX_LENGTH）より短くする。ほかの長さと比べた結果は .claude/skills/verify-knowledge/features/semantic-index.md の「本物のモデル」
 */
export const ATTACHMENT_CHUNK_MAX_LENGTH = 300;

/** 節に添える見出しの長さの上限。本文を見出しにしたノートやファイルでも、節ごとに長い文字を繰り返さない */
export const ANCESTOR_MAX_LENGTH = 100;

/** 節に添える見出し。識別子の途中では切らない（切ると、ERR_420 の見出しが ERR_42 に一致してしまう） */
const ancestorText = (text: string): string =>
  text.length <= ANCESTOR_MAX_LENGTH
    ? text
    : text.slice(0, beforePair(text, beforeIdentifier(text, 0, ANCESTOR_MAX_LENGTH)));

/** 1 つの添付ファイルから意味検索の索引に入れる節の数の上限。超えた分は埋め込まず、全文検索だけで見つける */
export const ATTACHMENT_CHUNKS_MAX = 200;

/** 意味検索の索引に入れる、添付ファイルの文字の 1 つの節 */
export interface AttachmentChunk {
  /** 節の番号。文字の順に 0 から */
  index: number;
  /** 節の文字（Markdown の形の見出しの行も含む）。検索の結果の抜粋を作る */
  excerpt: string;
  /** 埋め込む文字。「検索文書: 」とファイル名、親の見出しの階層（あれば）、節の文字を改行でつなぐ */
  text: string;
}

/**
 * 添付ファイルから取り出した文字を、意味検索の節に分ける。ノートの本文（embeddingChunks）と同じく見出しの行ごとに分け、
 * ATTACHMENT_CHUNK_MAX_LENGTH より長い節は段落、行、上限の順に細かい境で分ける（PDF のページには空行がないことが多い）。
 * 先頭から ATTACHMENT_CHUNKS_MAX 個までを返す。空なら何も返さない。CSV と TSV も返さない（表の行だけの節は、どの質問にも
 * 近くなって文章のファイルより上に出るので、全文検索だけで見つける）
 */
export function attachmentChunks({
  filename,
  text,
}: {
  filename: string;
  text: string;
}): AttachmentChunk[] {
  if (/\.[ct]sv$/i.test(filename)) return [];
  const headings = [...text.matchAll(/^(#{1,6})[ \t]+(\S.*)$/gm)].map((match) => ({
    depth: match[1]?.length ?? 1,
    text: (match[2] ?? '').trim(),
    offset: match.index,
  }));
  const chunks: AttachmentChunk[] = [];
  /** headingPath は範囲の頭の見出しまでの階層。最初の節には見出しの行が入るので親だけを、分けた 2 つ目からの節にはすべてを添える */
  const add = (headingPath: string[], range: Range) => {
    let path = headingPath.slice(0, -1);
    for (const { start, end } of pieces(
      text,
      trimmed(text, range),
      ATTACHMENT_CHUNK_MAX_LENGTH,
      cutAtLines,
    )) {
      if (chunks.length === ATTACHMENT_CHUNKS_MAX) return;
      const excerpt = text.slice(start, end);
      chunks.push({
        index: chunks.length,
        excerpt,
        text: [
          `${EMBEDDING_DOCUMENT_PREFIX}${filename}`,
          ...(path.length === 0 ? [] : [path.join(' > ')]),
          excerpt,
        ].join('\n'),
      });
      path = headingPath;
    }
  };
  add([], { start: 0, end: headings[0]?.offset ?? text.length });
  const ancestors: typeof headings = [];
  for (const [i, heading] of headings.entries()) {
    if (chunks.length === ATTACHMENT_CHUNKS_MAX) break;
    while ((ancestors.at(-1)?.depth ?? 0) >= heading.depth) ancestors.pop();
    ancestors.push(heading);
    add(
      ancestors.map((h) => ancestorText(h.text)),
      { start: heading.offset, end: headings[i + 1]?.offset ?? text.length },
    );
  }
  return chunks;
}

/** 本文の中の範囲。start から end の手前まで */
interface Range {
  start: number;
  end: number;
}

/**
 * 公開中の版を、意味検索の節に分ける。headings は公開中の版の見出し（ルートの見出しだけで、原文の位置付き）。
 * 最初の見出しより前の書き出しと、見出しごとに次の見出しの前までを 1 つの節にし、見出しの行は本文から除いて見出しの階層に入れる。
 * 見出しのない本文は全体が 1 つの節になる。空白だけの節は作らない（見出しだけの節の見出しは、子の節の階層に残る）。
 * EMBEDDING_CHUNK_MAX_LENGTH より長い節は段落（空行）の境で分け、1 つの段落が上限より長ければ上限ごとに切る。
 * 先頭から EMBEDDING_CHUNKS_MAX 個までを返す
 */
export function embeddingChunks(published: PublishedText): EmbeddingChunk[] {
  return sectionPieces(published).map(({ title, path, ...chunk }) => ({
    ...chunk,
    text: `${headText(title, path)}\n${published.body.slice(chunk.start, chunk.end)}`,
  }));
}

/** 節に分ける、公開中の版の題と本文と見出し */
interface PublishedText {
  title: string;
  body: string;
  headings: readonly NoteHeading[];
}

/** 埋め込む文字のうち、節の本文より前 */
const headText = (title: string, path: readonly string[]) =>
  [`${EMBEDDING_DOCUMENT_PREFIX}${title}`, ...(path.length === 0 ? [] : [path.join(' > ')])].join(
    '\n',
  );

/** embeddingChunks の節を、題と見出しの階層（path）をつなぐ前の形で返す */
function sectionPieces({
  title,
  body,
  headings,
}: PublishedText): (Omit<EmbeddingChunk, 'text'> & { title: string; path: string[] })[] {
  const out: (Omit<EmbeddingChunk, 'text'> & { title: string; path: string[] })[] = [];
  const add = (anchor: string | null, path: string[], range: Range) => {
    for (const piece of pieces(body, trimmed(body, range), EMBEDDING_CHUNK_MAX_LENGTH, cut)) {
      if (out.length === EMBEDDING_CHUNKS_MAX) return;
      out.push({ index: out.length, anchor, ...piece, title: title.trim(), path });
    }
  };
  add(null, [], { start: 0, end: headings[0]?.offset ?? body.length });
  /** いまの見出しとその親の見出し（浅いものから） */
  const ancestors: { depth: number; text: string }[] = [];
  for (const [i, { depth, text, anchor, offset }] of headings.entries()) {
    if (out.length === EMBEDDING_CHUNKS_MAX) break;
    while ((ancestors.at(-1)?.depth ?? 0) >= depth) ancestors.pop();
    ancestors.push({ depth, text: ancestorText(text.trim()) });
    const end = headings[i + 1]?.offset ?? body.length;
    add(
      anchor,
      ancestors.map((h) => h.text).filter((h) => h !== ''),
      { start: Math.min(afterHeading(body, offset), end), end },
    );
  }
  return out;
}

/**
 * 本文で見つけたもの（出た順）のうち、範囲に収まるものを返す関数。範囲も出た順に渡すと、いくつの節を調べても、見つけたものを
 * 1 度たどるだけで済む
 */
function inOrder<T extends Range>(items: readonly T[]): (range: Range) => T[] {
  let next = 0;
  return ({ start, end }) => {
    while ((items[next]?.start ?? start) < start) next++;
    const from = next;
    while ((items[next]?.start ?? end) < end) next++;
    return items.slice(from, next).filter((item) => item.end <= end);
  };
}

/**
 * 公開中の版の節（chunk。その版の原文の範囲）が、おすすめの検索の条件に合うかを調べる関数を作る。1 つの版の節をいくつ調べても、
 * 節に分けるのと、識別子と日付を探すのは 1 回だけ。
 * 識別子は、埋め込んだ文字（題・見出しの階層・節の本文）にどれも識別子全体で含むか（identifier.ts。同じノートのほかの節にある
 * 識別子は使わない）、日付と期間は meetsTimes（time-condition.ts）、求めている事実は writesFact（asked-fact.ts）で、どれも埋め込んだ文字
 * だけで確かめる。
 * 節の本文の識別子と日付は、本文全体の中で一致したところが節の範囲に収まるかで確かめる（長い節を上限で切った境目が識別子の
 * 途中にあっても、ERR_420 の ERR_42 までを ERR_42 と読まない。境目をまたぐ識別子は、どちらの節にもないとみなす）。
 * 範囲がその版の節のどれとも合わなければ false
 */
export function chunkChecker(
  published: PublishedText,
  {
    identifiers = [],
    times = [],
    asked,
  }: {
    identifiers?: readonly string[];
    times?: readonly TimeCondition[];
    asked?: AskedFact | undefined;
  },
): (chunk: { start: number; end: number }) => boolean {
  if (identifiers.length === 0 && times.length === 0 && !asked) return () => true;
  const { body } = published;
  const found = identifiers.map((identifier) => {
    const pattern = wholeTermPattern(identifier);
    const matches = Array.from(body.matchAll(new RegExp(pattern, 'giu')), (m) => ({
      start: m.index,
      end: m.index + m[0].length,
    }));
    return { whole: new RegExp(pattern, 'iu'), within: inOrder(matches) };
  });
  /** 題と、それぞれの見出しの日付。同じ見出しは、いくつの節の階層に入っていても 1 回だけ読む */
  const labelTimes = new Map<string, WrittenTime[]>();
  const timesOfLabel = (label: string) => {
    const read = labelTimes.get(label) ?? timesInLabel(label);
    labelTimes.set(label, read);
    return read;
  };
  const bodyTimesWithin = inOrder(times.length === 0 ? [] : timesInText(body));
  /** 条件に合う節の、始まり → 終わり */
  const usable = new Map<number, number>();
  for (const { title, path, start, end } of sectionPieces(published)) {
    const head = headText(title, path);
    const range = { start, end };
    if (
      found.every(({ whole, within }) => within(range).length > 0 || whole.test(head)) &&
      (times.length === 0 ||
        meetsTimes(times, [
          ...[title, ...path].flatMap(timesOfLabel),
          ...bodyTimesWithin(range),
        ])) &&
      (!asked || writesFact(asked, [title, ...path, body.slice(start, end)].join('\n')))
    ) {
      usable.set(start, end);
    }
  }
  return ({ start, end }) => usable.get(start) === end;
}

/**
 * 添付ファイルの節の文字が、おすすめの検索の日付・期間と、求めている事実の条件に合うかを調べる関数を作る。ノートの題・ファイル名・
 * 節の文字で確かめる。識別子は題を見ないので（SemanticQuery の withAttachments）、ここでは確かめない
 */
export function attachmentChunkChecker(
  { title, filename }: { title: string; filename: string },
  { times = [], asked }: { times?: readonly TimeCondition[]; asked?: AskedFact | undefined },
): (text: string) => boolean {
  const named = times.length === 0 ? [] : [...timesInLabel(title), ...timesInFilename(filename)];
  return (text) =>
    (times.length === 0 || meetsTimes(times, [...named, ...timesInText(text)])) &&
    (!asked || writesFact(asked, [title, filename, text].join('\n')));
}

/** 見出しの行（下線の見出しなら下線の行も）の次の位置 */
function afterHeading(body: string, offset: number): number {
  const next = (from: number) => {
    const newline = body.indexOf('\n', from);
    return newline === -1 ? body.length : newline + 1;
  };
  const line = next(offset);
  const underline = /^ {0,3}(?:=+|-+)[ \t]*(?:\n|$)/.exec(body.slice(line));
  return underline === null ? line : line + underline[0].length;
}

/** 範囲の前後の空白を除く */
function trimmed(body: string, { start, end }: Range): Range {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(body.charAt(s))) s++;
  while (e > s && /\s/.test(body.charAt(e - 1))) e--;
  return { start: s, end: e };
}

/** 節の本文を、上限に収まるまとまりに分ける。上限より長い段落は split で分ける。空の範囲なら何も返さない */
function pieces(
  body: string,
  range: Range,
  max: number,
  split: (body: string, range: Range, max: number) => Range[],
): Range[] {
  if (range.start === range.end) return [];
  if (range.end - range.start <= max) return [range];
  const out: Range[] = [];
  for (const unit of paragraphs(body, range).flatMap((p) => split(body, p, max))) {
    const last = out.at(-1);
    if (last !== undefined && unit.end - last.start <= max) last.end = unit.end;
    else out.push({ ...unit });
  }
  return out;
}

/** 範囲を空行で区切った段落（前後の空白を除く） */
function paragraphs(body: string, range: Range): Range[] {
  const text = body.slice(range.start, range.end);
  const out: Range[] = [];
  let from = 0;
  for (const blank of text.matchAll(/\n\s*\n/g)) {
    out.push(trimmed(body, { start: range.start + from, end: range.start + blank.index }));
    from = blank.index + blank[0].length;
  }
  out.push(trimmed(body, { start: range.start + from, end: range.end }));
  return out.filter((p) => p.start < p.end);
}

/** 上限より長い範囲を行に分け、1 行が上限より長ければ上限ごとに切る。上限に収まる範囲は分けない */
function cutAtLines(body: string, range: Range, max: number): Range[] {
  if (range.end - range.start <= max) return [range];
  const out: Range[] = [];
  for (let start = range.start; start < range.end; ) {
    const newline = body.indexOf('\n', start);
    const end = newline === -1 ? range.end : Math.min(newline, range.end);
    if (start < end) out.push(...cut(body, { start, end }, max, beforeIdentifier));
    start = end + 1;
  }
  return out;
}

/**
 * start から始まる節を end で切ると識別子の途中になるなら、識別子の前の位置を返す（節の文字だけで照合するので、ERR_420 を
 * 切ると ERR_42 に一致してしまう）。識別子をつくる文字が節の上限より長く続くなら、前で切っても途中で切れるので end のまま
 */
function beforeIdentifier(body: string, start: number, end: number): number {
  if (!IDENTIFIER_CHARACTER.test(body.charAt(end))) return end;
  let at = end;
  while (at > start && IDENTIFIER_CHARACTER.test(body.charAt(at - 1))) at--;
  const max = end - start;
  let to = end;
  while (to - at <= max && IDENTIFIER_CHARACTER.test(body.charAt(to))) to++;
  return to - at > max ? end : at;
}

/**
 * 切る位置がサロゲートペアの間なら、ペアの手前にずらす。片方だけのサロゲートは UTF-8 にできず、
 * 推論サーバーに送れる文字にならない
 */
const beforePair = (text: string, end: number) =>
  /[\uDC00-\uDFFF]/.test(text.charAt(end)) ? end - 1 : end;

/** 上限より長い範囲を上限ごとに切る。サロゲートペアの間では切らない。adjust は、切る位置を手前にずらす */
function cut(
  body: string,
  range: Range,
  max: number,
  adjust = (_body: string, _start: number, end: number) => end,
): Range[] {
  const out: Range[] = [];
  let start = range.start;
  while (range.end - start > max) {
    const end = adjust(body, start, beforePair(body, start + max));
    out.push({ start, end });
    start = end;
  }
  out.push({ start, end: range.end });
  return out;
}
