import { describe, expect, it } from 'vitest';
import { fuseRankings, RRF_K } from './hybrid.js';

/** 意味検索の並び。outdated は、書いた人が古いとしたノート */
const near = (ids: string[], outdated: string[] = []) =>
  ids.map((noteId) => ({ noteId, outdated: outdated.includes(noteId) }));

const ids = (fulltext: string[], semantic: string[], outdated?: string[]) =>
  fuseRankings(fulltext, near(semantic, outdated)).map((rank) => rank.noteId);

describe('fuseRankings', () => {
  it('経路ごとの順位 r（1 から）の 1/(60 + r) を合わせた大きい順に並べる', () => {
    expect(RRF_K).toBe(60);
    // b は全文 2 位・意味 3 位で 1/62 + 1/63。a と x は 1/61、y は 1/62、c は 1/63
    expect(ids(['a', 'b', 'c'], ['x', 'y', 'b'])).toEqual(['b', 'a', 'x', 'y', 'c']);
  });

  it('両方の経路にあるノートは 1 件にまとめ、経路ごとの順位を添える', () => {
    expect(fuseRankings(['a', 'b'], near(['b', 'c']))).toEqual([
      { noteId: 'b', fulltext: 2, semantic: 1 },
      { noteId: 'a', fulltext: 1, semantic: null },
      { noteId: 'c', fulltext: null, semantic: 2 },
    ]);
  });

  it('片方の経路が空なら、もう片方の順のまま', () => {
    expect(ids(['a', 'b', 'c'], [])).toEqual(['a', 'b', 'c']);
    expect(ids([], ['x', 'y'])).toEqual(['x', 'y']);
    expect(ids([], [])).toEqual([]);
  });

  it('同じ得点なら全文の順位の小さいもの、次に意味の順位の小さいものを先にする', () => {
    // p は全文 2 位・意味 3 位、q は全文 3 位・意味 2 位で、どちらも 1/62 + 1/63
    expect(ids(['a', 'p', 'q'], ['b', 'q', 'p'])).toEqual(['p', 'q', 'a', 'b']);
    // 全文の 1 位と意味の 1 位は同じ得点で、全文にあるほうを先にする
    expect(ids(['a'], ['b'])).toEqual(['a', 'b']);
  });

  // 先の 2 組は 5/198、最後の組は 2/99。逆数を小数で足すと B の得点がわずかに大きくなる。
  it.each([
    [12, 28, 39, 6],
    [28, 12, 39, 6],
    [30, 50, 39, 39],
  ])('分母が違っても同点なら全文順位を優先する A(%i, %i) と B(%i, %i)', (fa, sa, fb, sb) => {
    const ranked = (a: number, b: number, prefix: string) =>
      Array.from({ length: Math.max(a, b) }, (_, i) =>
        i + 1 === a ? 'A' : i + 1 === b ? 'B' : prefix + i,
      );
    expect(ids(ranked(fa, fb, 'f'), ranked(sa, sb, 's')).slice(0, 2)).toEqual(['A', 'B']);
  });

  it('古いとしたノートは、意味検索の並びで、すぐ後ろの 3 件までのいまのノートの後ろにする', () => {
    expect(ids([], ['old', 'a', 'b', 'c', 'd'], ['old'])).toEqual(['a', 'b', 'c', 'old', 'd']);
    // 全文検索でも意味検索でも見つけた新旧は、意味の近さが逆でも、いまのノートが先
    expect(ids(['new', 'old'], ['old', 'new'], ['old'])).toEqual(['new', 'old']);
    // 古いノートどうしの順は変えない
    expect(ids([], ['x', 'y', 'a'], ['x', 'y'])).toEqual(['a', 'x', 'y']);
  });
});
