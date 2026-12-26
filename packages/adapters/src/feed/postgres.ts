import type { FeedCursor, FeedPage, FeedRepository, NewFeedItem } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, desc, gt, lt, sql } from 'drizzle-orm';

const { feedItems } = schema;

/** フィードの項目。フィードのモジュールが持つテーブル（feed_items）だけを読み書きする */
export class PostgresFeedRepository implements FeedRepository {
  constructor(private readonly db: Db) {}

  /**
   * 項目を足す。届いた順の番号（seq）は INSERT で決まりコミットの順とは限らないので、同じキーのロックをコミットまで持ち、
   * feed_items への書き込みをトランザクションをまたいで直列にする（note_changes と同じ）。こうすると小さい番号の項目が
   * あとからコミットされることがなく、番号で覚えた境目や続きの位置が取りこぼさない
   */
  async add(item: NewFeedItem): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('feed_items'), 0)`);
      await tx
        .insert(feedItems)
        .values(item)
        .onConflictDoUpdate({
          target: feedItems.revisionId,
          // 番号も、足すときと同じく新しく振ったものにする
          set: {
            seq: sql`excluded.seq`,
            kind: item.kind,
            authorType: item.authorType,
            firstPost: item.firstPost,
            shared: item.shared,
            at: item.at,
          },
          setWhere: lt(feedItems.at, item.at),
        });
    });
  }

  async list({
    after,
    newerThan,
    limit,
  }: {
    after?: FeedCursor;
    newerThan?: FeedCursor;
    limit: number;
  }): Promise<FeedPage> {
    // 続きがあるかを知るために 1 件多く読む
    const rows = await this.db
      .select()
      .from(feedItems)
      .where(
        and(after && lt(feedItems.seq, after.seq), newerThan && gt(feedItems.seq, newerThan.seq)),
      )
      .orderBy(desc(feedItems.seq))
      .limit(limit + 1);
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return { items, next: rows.length > limit && last ? { seq: last.seq } : null };
  }
}
