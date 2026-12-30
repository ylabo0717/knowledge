import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import {
  FEED_VIEW_COOKIE,
  type FeedRow,
  feedRowLabel,
  feedRows,
  feedViewCookie,
  parseFeedView,
  readableFeedRevisions,
} from './feed-rows';

/** フィードの項目。届いた順の番号（seq）と、どのノートのどの版の掲載か */
const item = (seq: number, noteId: string, revision = 1) => ({
  seq,
  note: { id: noteId },
  revision,
  publishedRevision: revision,
});

/** 行ごとの、並べた項目の番号 */
const seqsOf = (rows: ReturnType<typeof feedRows>) =>
  rows.map((row) => row.items.map((i) => i.seq));

const labelOf = (row: FeedRow<unknown>) => feedRowLabel(row, wordsIn('FeedRows'));

describe('フィードの行（同じノートの掲載をまとめる）', () => {
  // 届いた新しい順。手順書 a が版 5・版 4・版 2 の 3 回流れ、そのあいだに b と c が 1 回ずつ流れた
  const page = [item(9, 'a', 5), item(8, 'b'), item(7, 'a', 4), item(6, 'c'), item(5, 'a', 2)];

  it('同じノートの掲載を、いちばん新しい掲載の位置の 1 行にまとめ、ほかのノートを上へ詰める', () => {
    const rows = feedRows(page, null, 'grouped');
    expect(seqsOf(rows)).toEqual([[9, 7, 5], [8], [6]]);
    expect(rows.map((row) => row.scope)).toEqual(['page', 'page', 'page']);
  });

  it('時系列では、まとめずに届いた順のまま 1 件ずつ並べる', () => {
    expect(seqsOf(feedRows(page, null, 'timeline'))).toEqual([[9], [8], [7], [6], [5]]);
  });

  it('前回の確認位置をまたいではまとめない。確認より後の側と確認済みの側で別の行にする', () => {
    // 7 まで確認した。a の版 5 は新しい側、版 4 と版 2 は確認済みの側
    const rows = feedRows(page, 7, 'grouped');
    expect(seqsOf(rows)).toEqual([[9], [8], [7, 5], [6]]);
    expect(rows.map((row) => row.scope)).toEqual(['unseen', 'unseen', 'seen', 'seen']);
  });

  it('境目を読む前（確認の記録を読んでいない・ない）にまとめた行と比べて、線より上の行は並びも開閉の有無も変わらない', () => {
    // 線より上の行の、先頭の項目と開閉（まとめの名前）があるか。開閉の有無が変わるとカードの高さが変わり、下の行が動く
    const shape = (rows: ReturnType<typeof feedRows>) =>
      rows.map((row) => [row.items[0].seq, labelOf(row) !== null]);
    const before = shape(feedRows(page, null, 'grouped'));
    const after = shape(feedRows(page, 7, 'grouped'));
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
    expect(after.slice(0, 2)).toEqual([
      [9, true],
      [8, false],
    ]);
  });

  it('線で分けて 1 件になった行にも、範囲と数の名前を付ける（線の反対側にも同じノートの行がある）', () => {
    const rows = feedRows(page, 7, 'grouped');
    expect(rows.map(labelOf)).toEqual([
      'このページの未確認の更新 1 件',
      null,
      'このページの確認済みの更新 2 件',
      null,
    ]);
  });

  it('時系列の行には名前を付けない', () => {
    expect(feedRows(page, null, 'timeline').map(labelOf)).toEqual([null, null, null, null, null]);
  });

  it('ページのどれもが同じ側なら、範囲はこのページ全体と言う', () => {
    expect(feedRows(page, 4, 'grouped').map((row) => row.scope)).toEqual(['page', 'page', 'page']);
    expect(feedRows(page, 9, 'grouped').map((row) => row.scope)).toEqual(['page', 'page', 'page']);
  });

  it('受け取った項目だけをまとめ、数は並べた掲載の数にする（ページの外や読めない版を足さない）', () => {
    const [row] = feedRows([item(3, 'a', 7), item(2, 'a', 3)], null, 'grouped');
    expect(row?.items.map((i) => i.revision)).toEqual([7, 3]);
    expect(row && labelOf(row)).toBe('このページの更新 2 件');
  });
});

describe('まとめた行の名前', () => {
  const page = [item(9, 'a', 5), item(8, 'a', 4), item(7, 'a', 3), item(6, 'a', 2)];

  it('1 件だけの行には付けない', () => {
    const [row] = feedRows([item(1, 'a')], null, 'grouped');
    expect(row && labelOf(row)).toBeNull();
  });

  it('まとめた範囲（このページ、線のどちら側か）と掲載の数を書く', () => {
    expect(feedRows(page, null, 'grouped').map(labelOf)).toEqual(['このページの更新 4 件']);
    expect(feedRows(page, 7, 'grouped').map(labelOf)).toEqual([
      'このページの未確認の更新 2 件',
      'このページの確認済みの更新 2 件',
    ]);
  });
});

describe('当時の版を読めるか', () => {
  it('旧版があるノートだけを 1 回ずつ問い合わせ、並んだ掲載の版のうち読めるものだけを返す', async () => {
    const asked: string[] = [];
    const readable = await readableFeedRevisions(
      [
        item(9, 'a', 5),
        item(8, 'b', 3),
        { ...item(7, 'a', 4), publishedRevision: 5 },
        { ...item(6, 'a', 2), publishedRevision: 5 },
      ],
      async (id) => {
        asked.push(id);
        // a の版 2 はほかの人に見せていない（読めない）。版 3 は掲載されていない
        return { revisions: [5, 4, 3].map((number) => ({ number, title: String(number) })) };
      },
    );
    expect(asked).toEqual(['a']);
    expect(readable).toEqual({ a: { 4: '4' } });
  });

  it('版の一覧を読めなければ（読めなくなった・取れなかった）、どの版にもリンクしない', async () => {
    const readable = await readableFeedRevisions(
      [{ ...item(1, 'a', 1), publishedRevision: 2 }],
      async () => null,
    );
    expect(readable).toEqual({ a: {} });
  });

  it('公開中の版だけなら問い合わせない', async () => {
    const readable = await readableFeedRevisions([item(2, 'a'), item(1, 'b')], async () => {
      throw new Error('呼ばない');
    });
    expect(readable).toEqual({});
  });
});

describe('並べ方を端末に残す Cookie', () => {
  it('時系列を選んでいなければ（ない・知らない値）、まとめて並べる', () => {
    expect(parseFeedView(undefined)).toBe('grouped');
    expect(parseFeedView('')).toBe('grouped');
    expect(parseFeedView('chronological')).toBe('grouped');
    expect(parseFeedView('timeline')).toBe('timeline');
  });

  it('時系列を選んだら 1 年残し、まとめるに戻したら消す', () => {
    expect(feedViewCookie('timeline', true)).toBe(
      `${FEED_VIEW_COOKIE}=timeline; Path=/; Max-Age=31536000; SameSite=Lax; Secure`,
    );
    expect(feedViewCookie('grouped', false)).toBe(
      `${FEED_VIEW_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`,
    );
  });
});
