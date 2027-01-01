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

/** メモリーに持つリンクのカード */
export class MemoryLinkCardRepository implements LinkCardRepository {
  private readonly cards = new Map<string, Card>();
  private readonly used = new Map<string, string[]>();

  constructor(readonly storageCleanups = new MemoryStorageCleanupRepository()) {}

  async replaceNote(
    noteId: string,
    urls: string[],
    { now, staleBefore }: { now: Date; staleBefore: Date },
  ): Promise<void> {
    for (const url of urls) {
      const card = this.cards.get(url);
      if (card === undefined) {
        this.cards.set(url, { content: null, readAt: null, attempts: 0, nextAttemptAt: now });
      } else if (
        card.nextAttemptAt === null &&
        (card.readAt === null || card.readAt < staleBefore)
      ) {
        this.cards.set(url, { ...card, attempts: 0, nextAttemptAt: now });
      }
    }
    this.used.set(noteId, urls);
    const inUse = new Set([...this.used.values()].flat());
    for (const [url, { content }] of this.cards) {
      if (inUse.has(url)) continue;
      this.cards.delete(url);
      await this.cleanUp(content, now);
    }
  }

  async listForNote(noteId: string): Promise<LinkCard[]> {
    return (this.used.get(noteId) ?? []).flatMap((url) => {
      const content = this.cards.get(url)?.content;
      return content ? [{ url, ...content }] : [];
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
    { now, retry }: { now: Date; retry: LinkCardRetry | null },
  ): Promise<boolean | 'conflict'> {
    const before = this.cards.get(url);
    if (before === undefined) return 'conflict';
    const card = { readAt: now, ...(retry ?? { attempts: 0, nextAttemptAt: null }) };
    if (image === 'keep') {
      this.cards.set(url, { ...card, content: { ...text, image: before.content?.image ?? null } });
      return true;
    }
    if (image !== null && !this.storageCleanups.take(linkCardImageKey(image.id))) return false;
    this.cards.set(url, { ...card, content: { ...text, image } });
    await this.cleanUp(before.content, now);
    return true;
  }

  async recordFailed(url: string, { attempts, nextAttemptAt }: LinkCardRetry): Promise<void> {
    const card = this.cards.get(url);
    if (card !== undefined) this.cards.set(url, { ...card, attempts, nextAttemptAt });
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
