import type { Words } from '../i18n/words';
import type { FeedItem } from './api';
import { arrivedAfterCheck } from './feed-check';

/**
 * フィードの並べ方。grouped（既定）は、取った 1 ページの中で
 * 同じノートの掲載を 1 枚のカードにまとめ、timeline はまとめる前の原本のまま、届いた順にすべて並べる。
 * どちらも同じ GET /feed の 1 ページを並べ替えるだけで、項目を足しも減らしもしない
 */
export type FeedView = 'grouped' | 'timeline';

/**
 * まとめた範囲。page はこのページ全体。ページに前回の確認より後の項目と確認済みの項目の両方があれば、
 * 線のどちら側か（unseen は確認より後、seen は確認済み）で分け、線をまたいでまとめない
 */
export type FeedRowScope = 'page' | 'unseen' | 'seen';

/** 一覧の 1 行（1 枚のカード）。items は届いた新しい順で、先頭の項目が行の位置とカードの印を決める */
export interface FeedRow<T> {
  items: readonly [T, ...T[]];
  scope: FeedRowScope;
  /**
   * 掲載の開閉を添えるか。grouped で、このページに同じノートの掲載が 2 件以上ある行（まとめた行と、線で分けた行）。
   * 線で分けて 1 件になった行にも添え、確認位置を読む前と後で線より上のカードの高さを変えない
   */
  history: boolean;
}

type Placed = Pick<FeedItem, 'seq'> & { note: Pick<FeedItem['note'], 'id'> };

/** このページに 2 回以上並んだノートの ID */
export function repeatedNoteIds(items: readonly Placed[]): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { note } of items) (seen.has(note.id) ? repeated : seen).add(note.id);
  return repeated;
}

/**
 * フィードの 1 ページ（items は届いた新しい順）を行に分ける。grouped なら、同じノートで線の同じ側の項目を、
 * そのうちいちばん新しく届いた項目の位置の 1 行にまとめ、ほかの行は順を保って上へ詰める。ページの境は越えない（受け取った分だけ）。
 * checked は前回の確認位置（lib/feed-check.ts）で、null なら境目を置かない。線より上の行は、境目を読む前（null）に分けたときと
 * 並びも開閉の有無（history）も変わらないので、確認位置を読んでも動かない
 */
export function feedRows<T extends Placed>(
  items: readonly T[],
  checked: number | null,
  view: FeedView,
): FeedRow<T>[] {
  const fresh = items.filter((item) => arrivedAfterCheck(item.seq, checked)).length;
  const split = fresh > 0 && fresh < items.length;
  const scopeOf = (item: T): FeedRowScope =>
    !split ? 'page' : arrivedAfterCheck(item.seq, checked) ? 'unseen' : 'seen';
  if (view === 'timeline') {
    return items.map((item) => ({ items: [item], scope: scopeOf(item), history: false }));
  }
  const repeated = repeatedNoteIds(items);
  const rows = new Map<string, { items: [T, ...T[]]; scope: FeedRowScope; history: boolean }>();
  for (const item of items) {
    const scope = scopeOf(item);
    const key = `${scope}:${item.note.id}`;
    const row = rows.get(key);
    if (row === undefined)
      rows.set(key, { items: [item], scope, history: repeated.has(item.note.id) });
    else row.items.push(item);
  }
  return [...rows.values()];
}

/**
 * 掲載の開閉に付ける名前。まとめた範囲と掲載の数を書く。開閉を添えない行（history でない）は null。
 * 狭い画面でも開閉が 1 行に収まるよう短くする（2 行に折れると、確認位置を読んだあとにカードの高さが変わる）
 */
export function feedRowLabel(row: FeedRow<unknown>, t: Words<'FeedRows'>): string | null {
  return row.history ? t('count', { scope: row.scope, count: row.items.length }) : null;
}

/** 旧版の掲載があるノートだけ、閲覧者の履歴で照合。掲載されていない版と読めない版の題は渡さない。 */
export async function readableFeedRevisions(
  items: readonly (Pick<Placed, 'note'> & Pick<FeedItem, 'revision' | 'publishedRevision'>)[],
  history: (
    noteId: string,
  ) => Promise<{ revisions: readonly { number: number; title: string }[] } | null>,
): Promise<Record<string, Record<number, string>>> {
  const ids = [
    ...new Set(
      items.filter((item) => item.revision !== item.publishedRevision).map((item) => item.note.id),
    ),
  ];
  return Object.fromEntries(
    await Promise.all(
      ids.map(async (id) => {
        const listed = new Set(
          items
            .filter((item) => item.note.id === id && item.revision !== item.publishedRevision)
            .map((item) => item.revision),
        );
        const revisions = (await history(id))?.revisions ?? [];
        return [
          id,
          Object.fromEntries(
            revisions.filter((r) => listed.has(r.number)).map((r) => [r.number, r.title]),
          ),
        ] as const;
      }),
    ),
  );
}

/**
 * 並べ方を残す Cookie の名前。画面のサーバーがフィードを描くときに読み、初めの描画から選んだ並べ方で出す
 * （localStorage だと読み込んだあとに組み直り、行が動く）。読み位置などの記録ではなく見せ方の選択なので、端末で残さない設定には含めない
 */
export const FEED_VIEW_COOKIE = 'knowledge-feed-view';

/** Cookie の値から読む。時系列を選んでいなければ（ない・知らない値）まとめる */
export function parseFeedView(value: string | undefined): FeedView {
  return value === 'timeline' ? 'timeline' : 'grouped';
}

const ONE_YEAR = 60 * 60 * 24 * 365;

/** document.cookie に書く文字列。時系列を選んだら 1 年残し、まとめる（既定）に戻したら消す。トップ（/）で読むので Path は / */
export function feedViewCookie(view: FeedView, secure: boolean): string {
  const value = view === 'timeline' ? 'timeline' : '';
  const maxAge = value === '' ? 0 : ONE_YEAR;
  return `${FEED_VIEW_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure ? '; Secure' : ''}`;
}
