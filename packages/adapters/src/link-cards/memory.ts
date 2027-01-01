import {
  type DueLinkCard,
  type LinkCard,
  type LinkCardContent,
  type LinkCardRepository,
  type LinkCardRetry,
  linkCardImageKey,
} from '@knowledge/core';
import { MemoryStorageCleanupRepository } from '../storage-cleanups/memory.js';

interface Card {
  content: LinkCardContent | null;
  readAt: Date | null;
  attempts: number;
  nextAttemptAt: Date | null;
}

/** 取り出した時刻（listedAt）より後に入った予約があるか */
const reservedAfter = ({ nextAttemptAt }: Card, listedAt: Date) =>
  nextAttemptAt !== null && nextAttemptAt > listedAt;

/** メモリーに持つリンクのカード */
export class MemoryLinkCardRepository implements LinkCardRepository {
  private readonly cards = new Map<string, Card>();
  /** ノートごとの、使う URL と使い始めた日時 */
  private readonly used = new Map<string, Map<string, Date>>();

  constructor(readonly storageCleanups = new MemoryStorageCleanupRepository()) {}

  async replaceNote(
    noteId: string,
    urls: string[],
    { now, staleBefore }: { now: Date; staleBefore: Date | null },
  ): Promise<void> {
    const before = this.used.get(noteId);
    const used = new Map(urls.map((url) => [url, before?.get(url) ?? now]));
    for (const [url, addedAt] of used) {
      const card = this.cards.get(url);
      if (card === undefined) {
        this.cards.set(url, { content: null, readAt: null, attempts: 0, nextAttemptAt: now });
      } else if (
        !before?.has(url) ||
        (staleBefore !== null &&
          card.nextAttemptAt === null &&
          (card.readAt === null || card.readAt < staleBefore || card.readAt < addedAt))
      ) {
        this.cards.set(url, { ...card, attempts: 0, nextAttemptAt: now });
      }
    }
    this.used.set(noteId, used);
    const inUse = new Set([...this.used.values()].flatMap((urlsInNote) => [...urlsInNote.keys()]));
    for (const [url, { content }] of this.cards) {
      if (inUse.has(url)) continue;
      this.cards.delete(url);
      await this.cleanUp(content, now);
    }
  }

  async listForNote(noteId: string): Promise<LinkCard[]> {
    return [...(this.used.get(noteId) ?? [])].flatMap(([url, addedAt]) => {
      const { content, readAt } = this.cards.get(url) ?? {};
      return content && readAt && readAt >= addedAt ? [{ url, ...content }] : [];
    });
  }

  async listDue(now: Date, limit: number): Promise<DueLinkCard[]> {
    return [...this.cards]
      .flatMap(([url, { attempts, nextAttemptAt: at }]) =>
        at !== null && at <= now ? [{ url, attempts, at }] : [],
      )
      .sort((a, b) => a.at.getTime() - b.at.getTime() || (a.url < b.url ? -1 : 1))
      .slice(0, limit)
      .map(({ url, attempts }) => ({ url, attempts }));
  }

  async recordRead(
    url: string,
    { image, ...text }: Parameters<LinkCardRepository['recordRead']>[1],
    { listedAt, retry }: { listedAt: Date; retry: LinkCardRetry | null },
  ): Promise<boolean | 'conflict'> {
    const before = this.cards.get(url);
    if (before === undefined) return 'conflict';
    const { attempts, nextAttemptAt } = before;
    const next = reservedAfter(before, listedAt)
      ? { attempts, nextAttemptAt }
      : (retry ?? { attempts: 0, nextAttemptAt: null });
    const card = { readAt: listedAt, ...next };
    if (image === 'keep') {
      this.cards.set(url, { ...card, content: { ...text, image: before.content?.image ?? null } });
      return true;
    }
    if (image !== null && !this.storageCleanups.take(linkCardImageKey(image.id))) return false;
    this.cards.set(url, { ...card, content: { ...text, image } });
    await this.cleanUp(before.content, listedAt);
    return true;
  }

  async recordFailed(url: string, retry: LinkCardRetry, listedAt: Date): Promise<void> {
    const card = this.cards.get(url);
    if (card === undefined || reservedAfter(card, listedAt)) return;
    const { attempts, nextAttemptAt } = retry;
    this.cards.set(url, { ...card, attempts, nextAttemptAt });
  }

  async usesStorageKey(storageKey: string): Promise<boolean> {
    return [...this.cards.values()].some(
      ({ content }) => content?.image != null && linkCardImageKey(content.image.id) === storageKey,
    );
  }

  private async cleanUp(content: LinkCardContent | null, now: Date): Promise<void> {
    if (content?.image != null) {
      await this.storageCleanups.reserve(linkCardImageKey(content.image.id), now);
    }
  }
}
