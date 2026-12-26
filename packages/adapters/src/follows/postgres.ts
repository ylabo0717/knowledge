import {
  type FollowNewsPosition,
  type FollowRepository,
  type Follows,
  type FollowTarget,
  type TagKey,
  tagKeyText,
  tagOf,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';

const { tagFollows, authorFollows, noteMutes, followNewsPositions, users } = schema;

/**
 * フォロー。フォローのテーブル（tag_follows・author_follows・note_mutes・follow_news_positions）だけに書く。人のいまの名前と状態は、すべてのモジュールが参照する
 * users と結合して読む（ノートの持ち主と同じ）
 */
export class PostgresFollowRepository implements FollowRepository {
  constructor(private readonly db: Db) {}

  async add(userId: string, target: FollowTarget, at: Date): Promise<void> {
    if ('tag' in target) {
      const muted = target.kind === 'mutedTag';
      const { key, name } = target.tag;
      await this.db
        .insert(tagFollows)
        .values({ userId, tag: tagKeyText(key), name, muted, createdAt: at })
        .onConflictDoUpdate({
          target: [tagFollows.userId, tagFollows.tag],
          set: { name, muted, createdAt: at },
          setWhere: ne(tagFollows.muted, muted),
        });
    } else if ('noteId' in target) {
      await this.db
        .insert(noteMutes)
        .values({ userId, noteId: target.noteId, createdAt: at })
        .onConflictDoNothing();
    } else {
      const muted = target.kind === 'mutedAuthor';
      await this.db
        .insert(authorFollows)
        .values({ userId, authorId: target.authorId, muted, createdAt: at })
        .onConflictDoUpdate({
          target: [authorFollows.userId, authorFollows.authorId],
          set: { muted, createdAt: at },
          setWhere: ne(authorFollows.muted, muted),
        });
    }
  }

  async remove(userId: string, target: FollowTarget): Promise<void> {
    if ('tag' in target) {
      await this.db
        .delete(tagFollows)
        .where(
          and(
            eq(tagFollows.userId, userId),
            eq(tagFollows.tag, tagKeyText(target.tag.key)),
            eq(tagFollows.muted, target.kind === 'mutedTag'),
          ),
        );
    } else if ('noteId' in target) {
      await this.db
        .delete(noteMutes)
        .where(and(eq(noteMutes.userId, userId), eq(noteMutes.noteId, target.noteId)));
    } else {
      await this.db
        .delete(authorFollows)
        .where(
          and(
            eq(authorFollows.userId, userId),
            eq(authorFollows.authorId, target.authorId),
            eq(authorFollows.muted, target.kind === 'mutedAuthor'),
          ),
        );
    }
  }

  async list(userId: string): Promise<Follows> {
    const [tags, authors, mutedNotes] = await Promise.all([
      this.db
        .select({ name: tagFollows.name, muted: tagFollows.muted, at: tagFollows.createdAt })
        .from(tagFollows)
        .where(eq(tagFollows.userId, userId))
        .orderBy(desc(tagFollows.createdAt), sql`${tagFollows.tag} collate "C"`),
      this.db
        .select({
          id: users.id,
          handle: users.handle,
          displayName: users.displayName,
          status: users.status,
          muted: authorFollows.muted,
          at: authorFollows.createdAt,
        })
        .from(authorFollows)
        .innerJoin(users, eq(users.id, authorFollows.authorId))
        .where(eq(authorFollows.userId, userId))
        .orderBy(desc(authorFollows.createdAt), sql`${users.handle} collate "C"`),
      this.db
        .select({ noteId: noteMutes.noteId, at: noteMutes.createdAt })
        .from(noteMutes)
        .where(eq(noteMutes.userId, userId))
        .orderBy(desc(noteMutes.createdAt), desc(noteMutes.noteId)),
    ]);
    const tagsOf = (muted: boolean) =>
      tags.filter((t) => t.muted === muted).map(({ name, at }) => ({ ...tagOf(name), at }));
    const authorsOf = (muted: boolean) =>
      authors
        .filter((a) => a.muted === muted)
        .map(({ id, handle, displayName, status, at }) => ({
          author: { id, handle, displayName, disabled: status === 'disabled' },
          at,
        }));
    return {
      tags: tagsOf(false),
      mutedTags: tagsOf(true),
      authors: authorsOf(false),
      mutedAuthors: authorsOf(true),
      mutedNotes,
    };
  }

  async mutesNote(userId: string, noteId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ noteId: noteMutes.noteId })
      .from(noteMutes)
      .where(and(eq(noteMutes.userId, userId), eq(noteMutes.noteId, noteId)));
    return row !== undefined;
  }

  async findAudience({
    ownerId,
    tags,
  }: {
    ownerId: string;
    tags: TagKey[];
  }): Promise<{ followerIds: string[]; muterIds: string[] }> {
    const [byAuthor, byTag] = await Promise.all([
      this.db
        .select({ userId: authorFollows.userId, muted: authorFollows.muted })
        .from(authorFollows)
        .where(eq(authorFollows.authorId, ownerId)),
      this.db
        .select({ userId: tagFollows.userId, muted: tagFollows.muted })
        .from(tagFollows)
        .where(inArray(tagFollows.tag, tags.map(tagKeyText))),
    ]);
    const idsOf = (muted: boolean) => [
      ...new Set([...byAuthor, ...byTag].filter((r) => r.muted === muted).map((r) => r.userId)),
    ];
    return { followerIds: idsOf(false), muterIds: idsOf(true) };
  }

  async removeNote(noteId: string): Promise<void> {
    await this.db.delete(noteMutes).where(eq(noteMutes.noteId, noteId));
  }

  async newsPosition(userId: string): Promise<FollowNewsPosition> {
    const [row] = await this.db
      .select({ seen: followNewsPositions.seenSeq, read: followNewsPositions.readSeq })
      .from(followNewsPositions)
      .where(eq(followNewsPositions.userId, userId));
    return row ?? { seen: 0, read: 0 };
  }

  async advanceNews(userId: string, to: 'seen' | 'read', seq: number): Promise<void> {
    await this.db
      .insert(followNewsPositions)
      .values({ userId, seenSeq: seq, readSeq: to === 'read' ? seq : 0 })
      .onConflictDoUpdate({
        target: followNewsPositions.userId,
        set: {
          seenSeq: sql`greatest(${followNewsPositions.seenSeq}, excluded.seen_seq)`,
          readSeq: sql`greatest(${followNewsPositions.readSeq}, excluded.read_seq)`,
        },
      });
  }
}
