/**
 * 検索の言い換えの提案。
 * 管理者が全体設定に登録した辞書の組（同じことを指す言い方）から、探した言葉の言い方をほかの言い方に替えた言葉を作る。
 * 提案は元の検索の結果を変えず、選んだときだけ関連候補として別に探す
 */

import { escapeRegExp, identifiersOf } from './identifier.js';

/** 言い換えの提案。探した言葉の中の from（辞書の言い方）を to に替えた言葉が q */
export interface Paraphrase {
  from: string;
  to: string;
  q: string;
}

/** 英数字の語をつくる文字。英数字で始まる・終わる言い方は、この文字の並びの途中では替えない（MongoDB の DB） */
const WORD_CHAR = /[A-Za-z0-9_]/;

/** 言い方を探す正規表現。英字の大文字と小文字を区別せず、言い方の中の空白はどの長さの空白にも当てはめる */
function phrasePattern(phrase: string): RegExp {
  const start = WORD_CHAR.test(phrase.at(0) ?? '') ? '(?<![A-Za-z0-9_])' : '';
  const end = WORD_CHAR.test(phrase.at(-1) ?? '') ? '(?![A-Za-z0-9_])' : '';
  return new RegExp(`${start}${escapeRegExp(phrase).replace(/\s+/g, '\\s+')}${end}`, 'giu');
}

/** required の識別子が、どれも available にそのまま（同じ数だけ）あるか */
function keepsIdentifiers(required: readonly string[], available: readonly string[]): boolean {
  const rest = [...available];
  return required.every((identifier) => {
    const index = rest.indexOf(identifier);
    if (index === -1) return false;
    rest.splice(index, 1);
    return true;
  });
}

/**
 * 探した言葉 q の言い換えの提案を、辞書の組の順、組の中の言い方の順に返す。
 * 組の言い方が q にあれば（英字の大文字と小文字は区別しない）、見つけたところをすべて同じ組のほかの言い方の 1 つに替える。
 * 識別子は文字列の一致を優先するので、q の識別子が言い換えた言葉にそのまま残らない提案（違う番号に替える・識別子の一部を替える）は出さない。
 * これで言い換えた言葉で探したノートは、どれも q の識別子を含む。同じ言葉になる提案は 1 つにし、英字の大小だけが変わるものは出さない
 */
export function paraphrasesOf(q: string, dictionary: readonly (readonly string[])[]): Paraphrase[] {
  const identifiers = identifiersOf(q);
  const seen = new Set([q.toLowerCase()]);
  const paraphrases: Paraphrase[] = [];
  for (const group of dictionary) {
    for (const from of group) {
      const pattern = phrasePattern(from);
      if (q.search(pattern) === -1) continue;
      for (const to of group) {
        if (to === from) continue;
        // 置き換える先は書いたまま入れる（$& などを解釈させない）
        const next = q.replace(pattern, () => to);
        const key = next.toLowerCase();
        if (seen.has(key) || !keepsIdentifiers(identifiers, identifiersOf(next))) continue;
        seen.add(key);
        paraphrases.push({ from, to, q: next });
      }
    }
  }
  return paraphrases;
}
