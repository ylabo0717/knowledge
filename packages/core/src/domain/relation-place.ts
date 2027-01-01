/** 関係の根拠が、いまの本文にもあるかを確かめる */

import { type BodyRange, type Markup, markupBetween, markupOf, plainRange } from './markup.js';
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

/** 付ける関係の根拠のあるところ。heading を省けば、文のある節を探す */
export type AskedPlace = Pick<RelationPlace, 'evidence'> & {
  heading?: RelationPlace['heading'] | undefined;
};

/** 1 つの本文から根拠を探す関数 */
export interface RelationPlaces {
  /** 節か文がなければ null */
  find(place: RelationPlace): LocatedPlace | null;
  /**
   * 付ける関係の根拠を探す。節を指さなければ、文がすぐ下にある節（小さい節の文なら、それを含む大きい節ではなく小さい節）にする。
   * 同じ文がいくつかの節にあれば、どの節のことかを決めつけずに断る（違う見出しの下に、例外などを出さないため）
   */
  locate(place: AskedPlace): LocatedPlace | 'not_found' | 'ambiguous';
}

const shown = (body: string, range: BodyRange, markup: Markup) =>
  squash(plainRange(body, range, range.start, [], markup).text).trim();

/** 根拠の文の、本文と比べる形。画面の文字か、原文の Markdown として読む */
const quotesOf = (evidence: string) =>
  [
    squash(evidence).trim(),
    shown(evidence, { start: 0, end: evidence.length }, markupOf(evidence)),
  ].filter((quote) => quote !== '');

/**
 * text の節に、根拠の文があるかを確かめる。見出しや文が変わって、付けたときと意味が違うかもしれない関係を、
 * 確かなものとして見せないために使う。画面に出る文字で比べるので、HTML のコメントの中の文は見つからない。
 * 文は、画面の文字でも、原文の Markdown でも渡せる。本文の記号は 1 度だけ読む
 */
export function relationPlacesIn(text: RelationText): RelationPlaces {
  const markup = markupOf(text.body);
  const sections = new Map<string | null, string>();
  /** 見出しごとの、すぐ下の文（小さい節を含まない）。節を指さない関係を付けるときだけ作る */
  let owns: { anchor: string | null; own: string }[] | undefined;
  const ownTexts = () => {
    const starts = [{ anchor: null, offset: 0 }, ...text.headings];
    const parts = markupBetween(
      markup,
      starts.map(({ offset }) => offset),
    );
    return parts.map((part, i) => {
      const start = starts[i]?.offset ?? 0;
      const end = starts[i + 1]?.offset ?? text.body.length;
      return { anchor: starts[i]?.anchor ?? null, own: shown(text.body, { start, end }, part) };
    });
  };
  const findQuote = (heading: string | null, quotes: readonly string[]) => {
    const range =
      heading === null
        ? { start: 0, end: text.headings[0]?.offset ?? text.body.length }
        : sectionRange(text, heading);
    if (range === null) return null;
    const section = sections.get(heading) ?? shown(text.body, range, markup);
    sections.set(heading, section);
    const found = quotes.find((quote) => section.includes(quote));
    if (found === undefined) return null;
    const at = text.headings.find((h) => h.anchor === heading);
    return { heading: at ? { text: at.text, anchor: at.anchor } : null, text: found };
  };
  const find = ({ heading, evidence }: RelationPlace) => findQuote(heading, quotesOf(evidence));
  return {
    find,
    locate({ heading, evidence }) {
      if (heading !== undefined) return find({ heading, evidence }) ?? 'not_found';
      const quotes = quotesOf(evidence);
      owns ??= ownTexts();
      const [first, second] = owns.filter(({ own }) => quotes.some((quote) => own.includes(quote)));
      if (second) return 'ambiguous';
      return (first && findQuote(first.anchor, quotes)) ?? 'not_found';
    },
  };
}
