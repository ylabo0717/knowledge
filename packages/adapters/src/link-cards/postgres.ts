import {
  type DueLinkCard,
  type LinkCardContent,
  type LinkCardRepository,
  linkCardImageKey,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  asc,
  eq,
  inArray,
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
    { now, staleBefore }: { now: Date; staleBefore: Date },
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (urls.length > 0) {
        await tx
          .insert(linkCards)
          .values(urls.map((url) => ({ url, nextAttemptAt: now })))
          .onConflictDoUpdate({
            target: linkCards.url,
            set: { nextAttemptAt: now, attempts: 0 },
            setWhere: and(
              isNull(linkCards.nextAttemptAt),
              or(isNull(linkCards.title), lt(linkCards.readAt, staleBefore)),
            ),
          });
        await tx
          .insert(noteLinkCards)
          .values(urls.map((url) => ({ noteId, url })))
          .onConflictDoNothing();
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

  removeNote(noteId: string, now: Date): Promise<void> {
    return this.replaceNote(noteId, [], { now, staleBefore: now });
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
    { title, description, image }: LinkCardContent,
    now: Date,
  ): Promise<boolean | 'conflict'> {
    return this.db.transaction(async (tx) => {
      const [before] = await tx
        .select({ imageId: linkCards.imageId })
        .from(linkCards)
        .where(eq(linkCards.url, url))
        .for('update');
      if (before === undefined) return 'conflict';
      if (image !== null && !(await takeReservation(tx, linkCardImageKey(image.id)))) return false;
      await tx
        .update(linkCards)
        .set({
          title,
          description,
          imageId: image?.id ?? null,
          imageContentType: image?.contentType ?? null,
          imageWidth: image?.width ?? null,
          imageHeight: image?.height ?? null,
          readAt: now,
          attempts: 0,
          nextAttemptAt: null,
        })
        .where(eq(linkCards.url, url));
      if (before.imageId !== null) await reserveCleanup(tx, linkCardImageKey(before.imageId), now);
      return true;
    });
  }

  async recordFailed(
    url: string,
    failure: { attempts: number; nextAttemptAt: Date | null },
  ): Promise<void> {
    await this.db.update(linkCards).set(failure).where(eq(linkCards.url, url));
  }

  async usesStorageKey(storageKey: string): Promise<boolean> {
    const rows = await this.db
      .select({ url: linkCards.url })
      .from(linkCards)
      .where(sql`${linkCardImageKey('')} || ${linkCards.imageId}::text = ${storageKey}`)
      .limit(1);
    return rows.length > 0;
  }
}
