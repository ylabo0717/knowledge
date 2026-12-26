import type { FeedCursor, FeedItem, FeedPage, FeedRepository, NewFeedItem } from '@knowledge/core';

/** メモリーに持つフィードの項目。テストや手元の試行で使う */
export class MemoryFeedRepository implements FeedRepository {
  /** 版の ID ごとの項目 */
  private readonly items = new Map<string, FeedItem>();
  /** 最後に付けた、届いた順の番号 */
  private lastSeq = 0;

  async add(item: NewFeedItem): Promise<void> {
    const existing = this.items.get(item.revisionId);
    if (existing === undefined || existing.at < item.at) {
      this.items.set(item.revisionId, { ...item, seq: ++this.lastSeq });
    }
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
    const sorted = [...this.items.values()]
      .filter((i) => after === undefined || i.seq < after.seq)
      .filter((i) => newerThan === undefined || i.seq > newerThan.seq)
      .toSorted((a, b) => b.seq - a.seq);
    const page = sorted.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((i) => ({ ...i })),
      next: sorted.length > limit && last ? { seq: last.seq } : null,
    };
  }
}
