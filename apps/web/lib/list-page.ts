/**
 * 続きの位置（API の nextCursor を cursor に付けて読む）で読む一覧の 1 ページに出すもの。トップの一覧・検索の結果・ブックマークで同じ形にする。
 * API は読めないノートを除くので、続きがあっても 0 件のページがありうる。0 件のページを「続きがある」「一覧に何もない」「続きのページの終わり」に
 * 分け、取れなかったときと合わせて、どれか 1 つだけを表す
 */
export type ListPage<T> =
  /** 並べるものがある。nextCursor があれば続きがある。continued は続きの位置から読んでいたか */
  | { kind: 'items'; items: readonly T[]; nextCursor: string | null; continued: boolean }
  /** このページに出せるものはないが、続きがある。何もないとは言わず、続きへのリンクを出す */
  | { kind: 'emptyPage'; nextCursor: string; continued: boolean }
  /** 先頭のページが 0 件で、続きもない（一覧にまだ何もない・検索全体で一致がない） */
  | { kind: 'none' }
  /** 続きのページが 0 件で、その先もない。前のページまでに並べたので、何もないとは言わない */
  | { kind: 'end' }
  /** 取れなかった（API の不調・届かない・壊れた位置）。continued は続きの位置から読んでいたか */
  | { kind: 'failed'; continued: boolean };

/** 一覧の言葉。続きへのリンク・終わり・読み込めなかったときの案内に使う */
export interface ListWords {
  /** 一覧の名前（「すべての更新を読み込めませんでした。」） */
  label: string;
  /** 続きのページへのリンクの名前（「次の更新を表示」） */
  more: string;
  /** 続きのページが 0 件で終わったときの案内（「これより前に更新されたノートはありません。」） */
  end: string;
}

/** cursor（先頭なら undefined）の位置から読んだページ（取れなければ null）を、出すものに分ける */
export function listPage<T>(
  cursor: string | undefined,
  page: { items: readonly T[]; nextCursor: string | null } | null,
): ListPage<T> {
  const continued = cursor !== undefined;
  if (page === null) return { kind: 'failed', continued };
  if (page.items.length > 0) {
    return { kind: 'items', items: page.items, nextCursor: page.nextCursor, continued };
  }
  if (page.nextCursor !== null)
    return {
      kind: 'emptyPage',
      nextCursor: page.nextCursor,
      continued,
    };
  return continued ? { kind: 'end' } : { kind: 'none' };
}
