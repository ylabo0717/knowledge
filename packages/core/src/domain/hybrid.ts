/**
 * おすすめの検索（GET /search の match が hybrid）で、全文検索と意味検索の順位を 1 つの並びにする。
 * このパッケージは外部の製品（DB、検索、ストレージ、認証など）を一切 import しない。
 */

/**
 * RRF（Reciprocal Rank Fusion）の定数。経路の中の順位 r（1 から）に 1/(RRF_K + r) を与える。評価（本物の ruri-v3 で 10 と 60）で
 * 上位 3 件が変わらなかったので、RRF の提案の論文の値の 60 にする
 */
export const RRF_K = 60;

/** 統合する前に、それぞれの経路から取るノートの数。本物のモデルの評価では、どちらの経路の候補もこの数に届かなかった */
export const HYBRID_CANDIDATES = 50;

/**
 * 書いた人が古いとしたノートを、意味検索の並びで後ろにする数。同じ内容の新旧のノートは続けて並ぶことが多いので、
 * 数件の差なら入れ替える。はっきり近いノートは、古くても見つかるよう上のほうに残す
 */
const OUTDATED_DEMOTION = 3;

/** 意味検索の並びの 1 件。outdated は、書いた人が古いとしたか */
export interface SemanticRank {
  noteId: string;
  outdated: boolean;
}

/** 意味検索の並び（近い順）で、古いとしたノートを、すぐ後ろの OUTDATED_DEMOTION 件までのいまのノートの後ろにする */
const demoteOutdated = (semantic: readonly SemanticRank[]) =>
  semantic
    // 端数で、ちょうど OUTDATED_DEMOTION 件後ろのノートとの同点をなくす
    .map((rank, i) => ({ ...rank, position: rank.outdated ? i + OUTDATED_DEMOTION + 0.5 : i }))
    .toSorted((a, b) => a.position - b.position);

/** 統合した並びの 1 件。経路ごとの順位（1 から）。その経路の候補になければ null */
export interface FusedRank {
  noteId: string;
  fulltext: number | null;
  semantic: number | null;
}

/** 両方で見つかれば 1/f + 1/s を通分する。片方だけならその経路の逆数を使う */
function scoreOf({ fulltext, semantic }: FusedRank) {
  const f = fulltext === null ? 0 : RRF_K + fulltext;
  const s = semantic === null ? 0 : RRF_K + semantic;
  if (f === 0 || s === 0) return { numerator: 1, denominator: f + s };
  return { numerator: f + s, denominator: f * s };
}

/**
 * 1/72 + 1/88 と 1/99 + 1/66 のように、同点でも小数で足すと差が出るので整数のまま比べる。
 * 各経路が 50 件までなら、交差積は最大でも 220 × 110² で整数の精度に収まる
 */
function byScore(a: FusedRank, b: FusedRank) {
  const left = scoreOf(a);
  const right = scoreOf(b);
  return right.numerator * left.denominator - left.numerator * right.denominator;
}

/** 順位の小さいものを先にする。候補になければ後ろ */
const byRank = (a: number | null, b: number | null) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b;

/**
 * 全文検索と意味検索のノートの並び（どちらもよいものから順で、同じノートは 1 度だけ）を RRF で 1 つにする。
 * 全文検索の並びは、索引が古いとしたノートを後ろにしている。意味検索の並びは近さだけの順なので、ここで少し後ろにしてから順位を付ける。
 * 得点は経路ごとの 1/(RRF_K + 順位) の和で、大きい順。同じ得点なら全文の順位、意味の順位、ノートの ID の順で決める。
 */
export function fuseRankings(
  fulltext: readonly string[],
  semantic: readonly SemanticRank[],
): FusedRank[] {
  const ranks = new Map<string, FusedRank>();
  const rankOf = (noteId: string) => {
    let rank = ranks.get(noteId);
    if (rank === undefined) {
      rank = { noteId, fulltext: null, semantic: null };
      ranks.set(noteId, rank);
    }
    return rank;
  };
  fulltext.forEach((noteId, i) => {
    rankOf(noteId).fulltext = i + 1;
  });
  demoteOutdated(semantic).forEach(({ noteId }, i) => {
    rankOf(noteId).semantic = i + 1;
  });
  return [...ranks.values()].toSorted(
    (a, b) =>
      byScore(a, b) ||
      byRank(a.fulltext, b.fulltext) ||
      byRank(a.semantic, b.semantic) ||
      (a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0),
  );
}
