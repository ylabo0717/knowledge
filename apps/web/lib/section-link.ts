import { type SearchMatch, searchMatch } from '@knowledge/contract';
import type { Note } from './api';
import { parseRevisionNumber, revisionPagePath } from './revision-display';

/**
 * 読む人が見出しからコピーする最新のこの節のリンク、版の比べる画面から開く版の全文のリンクと、節へのリンクで着いたときの扱い。
 * 検索の結果の「該当箇所へ」も同じ最新のこの節のリンクで、着いたときの扱いもここで決める。
 * リンクに入れるのはノートの ID・版の番号・見出しのアンカーだけで、検索語・個人の読む位置・本文は入れない
 */

/** 最新のこの節のリンクが指すもの。revision はリンクを作った人が読んでいた公開中の版、heading はその版の見出しのアンカー */
export interface SectionLink {
  revision: number;
  heading: string;
}

/**
 * 最新のこの節のリンク（/notes/{ID}?revision={版}&heading={アンカー}）。開くといつも最新の公開版を出し、版が変わっていれば知らせる。
 * ページの中の位置（#）は付けない。ブラウザーが先に移らないようにし、着いた画面が版を比べてから移るかを決める。
 * 節が分からなければ（heading が null）、ノートのパス
 */
export function sectionLinkPath(
  id: string,
  { revision, heading }: { revision: number; heading: string | null },
): string {
  const note = `/notes/${encodeURIComponent(id)}`;
  if (heading === null) return note;
  return `${note}?${new URLSearchParams({ revision: String(revision), heading })}`;
}

/** この版の全文のリンク（版の画面の Markdown の全文）。版はあとで変わらないが、節の位置へは移らない */
export function revisionTextPath(id: string, revision: number): string {
  return revisionPagePath(id, revision, 'full');
}

/** 読む画面の URL の検索の値（Next.js の searchParams）から、最新のこの節のリンクを読む。両方がそろわないか、形が違えば null */
export function parseSectionLink(
  params: Record<string, string | string[] | undefined>,
): SectionLink | null {
  const { revision, heading } = params;
  if (typeof revision !== 'string' || typeof heading !== 'string' || heading === '') return null;
  const number = parseRevisionNumber(revision);
  return number === null ? null : { revision: number, heading };
}

/**
 * 検索の結果の「該当箇所へ」（最新のこの節のリンク）で移るときに、検索の画面がタブ（sessionStorage）に残すもの。
 * 検索した言葉は共有される URL に入れないので、URL の外で読む画面へ渡す。同じタブの中だけで使い、ログインを挟んでも残る。
 * id・revision・heading は移った先のリンクで、着いたリンクと同じときだけ検索から来たとする
 */
export interface SearchOrigin extends SectionLink {
  id: string;
  /** 検索した言葉。版が変わっていたら、これと match で一致を確かめ直す */
  q: string;
  /** 検索した一致のしかた */
  match: SearchMatch;
  /** 検索の結果のページのパス。どの節か分からなかったときの「もう一度検索」の行き先 */
  back: string;
}

/** タブに残すときの名前 */
export const SEARCH_ORIGIN_KEY = 'knowledge:search-origin';

/** タブに残した文字列を読み直す。残した形でないもの、検索の画面でない戻り先は null */
export function parseSearchOrigin(raw: string | null): SearchOrigin | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { id, revision, heading, q, match, back } = value as Record<string, unknown>;
  const parsedMatch = searchMatch.safeParse(match);
  if (
    typeof id !== 'string' ||
    typeof revision !== 'number' ||
    typeof heading !== 'string' ||
    typeof q !== 'string' ||
    !parsedMatch.success ||
    typeof back !== 'string' ||
    !back.startsWith('/search?')
  ) {
    return null;
  }
  return { id, revision, heading, q, match: parsedMatch.data, back };
}

/**
 * 節へのリンクで着いたときの扱い。
 * same: リンクを作ったときと同じ版で、その節がある。版は書き換わらないので同じ中身で、その節へ移る（検索から来ても同じ）。
 * recheck: 検索の結果から来たが、検索したあとに公開し直されて版が違う（いまの版にその節がないときも）。古い節へは移らず、
 *   検索した言葉（q）と一致のしかた（match）でいまの版の一致を確かめ直し、一致した節へ移る。分からなければ（語が節に散ったときも）
 *   検索の結果のページ（back）へ案内する。
 * revised: 版が変わったが、同じアンカーの節がいまの版にある。前に同じ名前の見出しを足すとアンカーが別の節を指すので、
 *   同じ節とは決めつけず、移らずに知らせて選ばせる（text はいまの版のその見出しの文字）。
 * missing: いまの版にその節がない。from と to は、リンクを作ったときの版といまの公開中の版
 */
export type SectionLanding =
  | { kind: 'same'; heading: string }
  | { kind: 'recheck'; q: string; match: SearchMatch; back: string }
  | { kind: 'revised'; from: number; to: number; heading: string; text: string }
  | { kind: 'missing'; from: number; to: number; heading: string };

/**
 * リンク（link）で、いま出している公開中の版（note）に着いたときの扱い。
 * origin はタブに残した検索の結果からの移動（なければ null）で、着いたリンクへのものなら検索から来たとする
 */
export function sectionLanding(
  link: SectionLink,
  note: Pick<Note, 'id' | 'revision' | 'headings'>,
  origin: SearchOrigin | null,
): SectionLanding {
  const found = note.headings.find((heading) => heading.anchor === link.heading);
  if (found !== undefined && link.revision === note.revision) {
    return { kind: 'same', heading: link.heading };
  }
  if (
    origin !== null &&
    origin.id === note.id &&
    origin.revision === link.revision &&
    origin.heading === link.heading
  ) {
    return { kind: 'recheck', q: origin.q, match: origin.match, back: origin.back };
  }
  if (found === undefined) {
    return { kind: 'missing', from: link.revision, to: note.revision, heading: link.heading };
  }
  return {
    kind: 'revised',
    from: link.revision,
    to: note.revision,
    heading: link.heading,
    text: found.text,
  };
}

/**
 * 検索し直した結果のうち、このノートのもの（なければ undefined）から、移る節のアンカーを決める。
 * 出している版（revision）の結果で、一致したところを含む節が決まっていればその節。もう一致しない、節が決まらない、
 * さらに公開し直されて版が違うときは、どの節か分からない（null）
 */
export function recheckedHeading(
  result: { revision: number; heading?: { anchor: string } } | undefined,
  revision: number,
): string | null {
  if (result?.revision !== revision || result.heading === undefined) return null;
  return result.heading.anchor;
}
