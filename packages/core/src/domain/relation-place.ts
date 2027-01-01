/** 関係の根拠が、いまの本文にもあるかを確かめる */

import { type BodyRange, type Markup, markupOf, plainRange } from './markup.js';
import { type LinkContext, type Note, sectionRange } from './note.js';
import type { RelationPlace } from './relation.js';
import { squash } from './search.js';

/** 根拠を確かめる本文。下書きなら、いま書いてある見出し */
type RelationText = Pick<Note, 'body' | 'headings'>;

/** 根拠が見つかったところ。heading は節の見出し、text は比べるためにそろえた文 */
interface LocatedPlace {
  heading: LinkContext['heading'];
  text: string;
}

/** 根拠のあるところ。heading を省けば、文のある節を探す */
export type AskedPlace = Pick<RelationPlace, 'evidence'> & {
  heading?: RelationPlace['heading'] | undefined;
};

/** 根拠を本文から探す関数。節か文がなければ null */
export type FindPlace = (place: AskedPlace) => LocatedPlace | null;

const shown = (body: string, range: BodyRange, markup: Markup) =>
  squash(plainRange(body, range, range.start, [], markup).text).trim();

/**
 * text の節に、根拠の文があるかを確かめる関数。節か文がなければ null。見出しや文が変わって、付けたときと意味が違うかもしれない関係を、
 * 確かなものとして見せないために使う。画面に出る文字で比べるので、HTML のコメントの中の文は見つからない。
 * 文は、画面の文字でも、原文の Markdown でも渡せる。本文の記号は 1 度だけ読む。
 * 節を指さなければ、本文の上から、文がすぐ下にある節（小さい節の文なら、それを含む大きい節ではなく小さい節）を探す
 */
export function relationPlacesIn(text: RelationText): FindPlace {
  const markup = markupOf(text.body);
  const sections = new Map<string | null, string>();
  const textOf = (heading: string | null) => {
    const range =
      heading === null
        ? { start: 0, end: text.headings[0]?.offset ?? text.body.length }
        : sectionRange(text, heading);
    if (range === null) return null;
    const section = sections.get(heading) ?? shown(text.body, range, markup);
    sections.set(heading, section);
    return section;
  };
  /** すぐ下の文。見出しごとに本文の記号をすべて読むので、もう一度探すときのために覚えておく */
  const owns: string[] = [];
  /** quotes のどれかがすぐ下にある最初の節。最初の見出しより前なら null、どこにもなければ undefined */
  const sectionWith = (quotes: readonly string[]): string | null | undefined => {
    const starts = [{ anchor: null, offset: 0 }, ...text.headings];
    return starts.find(({ offset }, i) => {
      const end = starts[i + 1]?.offset ?? text.body.length;
      const own = owns[i] ?? shown(text.body, { start: offset, end }, markup);
      owns[i] = own;
      return quotes.some((quote) => own.includes(quote));
    })?.anchor;
  };
  return ({ heading, evidence }) => {
    const quotes = [
      squash(evidence).trim(),
      shown(evidence, { start: 0, end: evidence.length }, markupOf(evidence)),
    ].filter((quote) => quote !== '');
    const anchor = heading === undefined ? sectionWith(quotes) : heading;
    const section = anchor === undefined ? null : textOf(anchor);
    const found = section === null ? undefined : quotes.find((quote) => section.includes(quote));
    if (found === undefined) return null;
    const at = text.headings.find((h) => h.anchor === anchor);
    return { heading: at ? { text: at.text, anchor: at.anchor } : null, text: found };
  };
}
