import { type SearchMatch, searchTerms, type TextMatch } from '@knowledge/contract';
import type { TextSearch } from '@knowledge/core';

/** 語の識別子（ERR_42 など）を識別子全体で照合する一致のしかたか。partial は識別子の途中にも、literal は q をそのまま一致させる */
export const matchesWholeIdentifiers = (match: SearchMatch): boolean =>
  match === 'hybrid' || match === 'all';

/** 下書き・本・「使い方」を探す入力（契約の textSearch）を、探す語と照合のしかたにする。q がなければ探さない */
export const textSearchOf = ({
  q,
  match,
}: {
  q?: string | undefined;
  match: TextMatch;
}): TextSearch =>
  q === undefined
    ? {}
    : { terms: searchTerms(q, match), wholeIdentifiers: matchesWholeIdentifiers(match) };
