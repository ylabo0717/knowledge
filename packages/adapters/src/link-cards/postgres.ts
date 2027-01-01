import {
  type DueLinkCard,
  type LinkCard,
  type LinkCardImage,
  type LinkCardRepository,
  type LinkCardRetry,
  linkCardImageKey,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { reserveCleanup, takeReservation } from '../storage-cleanups/postgres.js';

const { linkCards, noteLinkCards } = schema;

/** リンクのカード。このモジュールが持つ link_cards と note_link_cards を読み書きする */
export class PostgresLinkCardRepository implements LinkCardRepository {
  constructor(private readonly db: Db) {}

  async replaceNote(
    noteId: string,
    urls: string[],
    { now, staleBefore }: { now: Date; staleBefore: Date | null },
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (urls.length > 0) {
        await tx
          .insert(linkCards)
          .values(urls.map((url) => ({ url, nextAttemptAt: now })))
          .onConflictDoNothing();
        const added = await tx
          .insert(noteLinkCards)
          .values(urls.map((url) => ({ noteId, url, addedAt: now })))
          .onConflictDoNothing()
          .returning({ url: noteLinkCards.url });
        await tx
          .update(linkCards)
          .set({ nextAttemptAt: now, attempts: 0 })
          .from(noteLinkCards)
          .where(
            and(
              eq(noteLinkCards.noteId, noteId),
              eq(noteLinkCards.url, linkCards.url),
              inArray(linkCards.url, urls),
              or(
                inArray(
                  linkCards.url,
                  added.map(({ url }) => url),
                ),
                staleBefore
                  ? and(
                      isNull(linkCards.nextAttemptAt),
                      or(
                        isNull(linkCards.readAt),
                        lt(linkCards.readAt, staleBefore),
                        lt(linkCards.readAt, noteLinkCards.addedAt),
                      ),
                    )
                  : undefined,
              ),
            ),
          );
      }
      const dropped = await tx
        .delete(noteLinkCards)
        .where(
          and(
            eq(noteLinkCards.noteId, noteId),
            urls.length > 0 ? notInArray(noteLinkCards.url, urls) : undefined,
          ),
        )
        .returning({ url: noteLinkCards.url });
      if (dropped.length === 0) return;
      const unused = await tx
        .delete(linkCards)
        .where(
          and(
            inArray(
              linkCards.url,
              dropped.map(({ url }) => url),
            ),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(noteLinkCards)
                .where(eq(noteLinkCards.url, linkCards.url)),
            ),
          ),
        )
        .returning({ imageId: linkCards.imageId });
      for (const { imageId } of unused) {
        if (imageId !== null) await reserveCleanup(tx, linkCardImageKey(imageId), now);
      }
    });
  }

  async listForNote(noteId: string): Promise<LinkCard[]> {
    const rows = await this.db
      .select({
        url: linkCards.url,
        title: linkCards.title,
        description: linkCards.description,
        imageId: linkCards.imageId,
        contentType: linkCards.imageContentType,
        width: linkCards.imageWidth,
        height: linkCards.imageHeight,
      })
      .from(noteLinkCards)
      .innerJoin(linkCards, eq(linkCards.url, noteLinkCards.url))
      .where(
        and(
          eq(noteLinkCards.noteId, noteId),
          isNotNull(linkCards.title),
          gte(linkCards.readAt, noteLinkCards.addedAt),
        ),
      );
    return rows.map(({ url, title, description, imageId, contentType, width, height }) => ({
      url,
      title: title ?? '',
      description,
      image:
        imageId === null ? null : ({ id: imageId, contentType, width, height } as LinkCardImage),
    }));
  }

  listDue(now: Date, limit: number): Promise<DueLinkCard[]> {
    return this.db
      .select({ url: linkCards.url, attempts: linkCards.attempts })
      .from(linkCards)
      .where(lte(linkCards.nextAttemptAt, now))
      .orderBy(asc(linkCards.nextAttemptAt), asc(linkCards.url))
      .limit(limit);
  }

  recordRead(
    url: string,
    { title, description, image }: Parameters<LinkCardRepository['recordRead']>[1],
    { listedAt, retry }: { listedAt: Date; retry: LinkCardRetry | null },
  ): Promise<boolean | 'conflict'> {
    return this.db.transaction(async (tx) => {
      const [before] = await tx
        .select({
          imageId: linkCards.imageId,
          attempts: linkCards.attempts,
          nextAttemptAt: linkCards.nextAttemptAt,
        })
        .from(linkCards)
        .where(eq(linkCards.url, url))
        .for('update');
      if (before === undefined) return 'conflict';
      const { attempts, nextAttemptAt } = before;
      const next =
        nextAttemptAt && nextAttemptAt > listedAt
          ? { attempts, nextAttemptAt }
          : (retry ?? { attempts: 0, nextAttemptAt: null });
      const read = { title, description, readAt: listedAt, ...next };
      if (image === 'keep') {
        await tx.update(linkCards).set(read).where(eq(linkCards.url, url));
        return true;
      }
      if (image !== null && !(await takeReservation(tx, linkCardImageKey(image.id)))) return false;
      await tx
        .update(linkCards)
        .set({
          ...read,
          imageId: image?.id ?? null,
          imageContentType: image?.contentType ?? null,
          imageWidth: image?.width ?? null,
          imageHeight: image?.height ?? null,
        })
        .where(eq(linkCards.url, url));
      if (before.imageId !== null)
        await reserveCleanup(tx, linkCardImageKey(before.imageId), listedAt);
      return true;
    });
  }

  async recordFailed(
    url: string,
    { attempts, nextAttemptAt }: LinkCardRetry,
    listedAt: Date,
  ): Promise<void> {
    await this.db
      .update(linkCards)
      .set({ attempts, nextAttemptAt })
      .where(
        and(
          eq(linkCards.url, url),
          or(isNull(linkCards.nextAttemptAt), lte(linkCards.nextAttemptAt, listedAt)),
        ),
      );
  }

  async usesStorageKey(storageKey: string): Promise<boolean> {
    const prefix = linkCardImageKey('');
    if (!storageKey.startsWith(prefix)) return false;
    const rows = await this.db
      .select({ url: linkCards.url })
      .from(linkCards)
      .where(eq(linkCards.imageId, storageKey.slice(prefix.length)));
    return rows.length > 0;
  }
}
