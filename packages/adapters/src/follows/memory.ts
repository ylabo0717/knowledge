import {
  type FollowedAuthor,
  type FollowNewsPosition,
  type FollowRepository,
  type Follows,
  type FollowTarget,
  type TagKey,
  tagKeyText,
} from '@knowledge/core';
import type { MemoryUserRepository } from '../users/memory.js';

/** メモリーに持つフォロー。テストや手元の試行で使う。人の名前と状態は、読むときに users から引く */
export class MemoryFollowRepository implements FollowRepository {
  private readonly rows: { userId: string; target: FollowTarget; at: Date }[] = [];
  private readonly positions = new Map<string, FollowNewsPosition>();

  constructor(private readonly users: MemoryUserRepository) {}

  async add(userId: string, target: FollowTarget, at: Date): Promise<void> {
    const now = this.rows.find((r) => r.userId === userId && sameSubject(r.target, target));
    if (now?.target.kind === target.kind) return;
    if (now !== undefined) await this.remove(userId, now.target);
    this.rows.push({ userId, target, at });
  }

  async remove(userId: string, target: FollowTarget): Promise<void> {
    const i = this.rows.findIndex(
      (r) => r.userId === userId && r.target.kind === target.kind && sameSubject(r.target, target),
    );
    if (i >= 0) this.rows.splice(i, 1);
  }

  async list(userId: string): Promise<Follows> {
    const mine = this.rows.filter((r) => r.userId === userId);
    const tagsOf = (kind: 'tag' | 'mutedTag') =>
      mine
        .flatMap(({ target, at }) => (target.kind === kind ? [{ ...target.tag, at }] : []))
        .toSorted(
          (a, b) => newestFirst(a.at, b.at) || byCode(tagKeyText(a.key), tagKeyText(b.key)),
        );
    const authorsOf = (kind: 'author' | 'mutedAuthor') =>
      mine
        .flatMap(({ target, at }): FollowedAuthor[] => {
          if (target.kind !== kind) return [];
          const author = this.users.owner(target.authorId);
          return author === null ? [] : [{ author, at }];
        })
        .toSorted((a, b) => newestFirst(a.at, b.at) || byCode(a.author.handle, b.author.handle));
    return {
      tags: tagsOf('tag'),
      mutedTags: tagsOf('mutedTag'),
      authors: authorsOf('author'),
      mutedAuthors: authorsOf('mutedAuthor'),
      mutedNotes: mine
        .flatMap(({ target, at }) => ('noteId' in target ? [{ noteId: target.noteId, at }] : []))
        .toSorted((a, b) => newestFirst(a.at, b.at) || byCode(b.noteId, a.noteId)),
    };
  }

  async mutesNote(userId: string, noteId: string): Promise<boolean> {
    return this.rows.some(
      (r) => r.userId === userId && 'noteId' in r.target && r.target.noteId === noteId,
    );
  }

  async findAudience({
    ownerId,
    tags,
  }: {
    ownerId: string;
    tags: TagKey[];
  }): Promise<{ followerIds: string[]; muterIds: string[] }> {
    const matched = this.rows.filter(
      ({ target }) =>
        ('authorId' in target && target.authorId === ownerId) ||
        ('tag' in target && tags.includes(target.tag.key)),
    );
    const idsOf = (kinds: FollowTarget['kind'][]) => [
      ...new Set(matched.filter((r) => kinds.includes(r.target.kind)).map((r) => r.userId)),
    ];
    return { followerIds: idsOf(['author', 'tag']), muterIds: idsOf(['mutedAuthor', 'mutedTag']) };
  }

  async removeNote(noteId: string): Promise<void> {
    const kept = this.rows.filter((r) => !('noteId' in r.target && r.target.noteId === noteId));
    this.rows.splice(0, this.rows.length, ...kept);
  }

  async newsPosition(userId: string): Promise<FollowNewsPosition> {
    return this.positions.get(userId) ?? { seen: 0, read: 0 };
  }

  async advanceNews(userId: string, to: 'seen' | 'read', seq: number): Promise<void> {
    const { seen, read } = await this.newsPosition(userId);
    this.positions.set(userId, {
      seen: Math.max(seen, seq),
      read: to === 'read' ? Math.max(read, seq) : read,
    });
  }
}

/** 同じタグか人かノートか。フォローかミュートかは問わない */
function sameSubject(a: FollowTarget, b: FollowTarget): boolean {
  if ('tag' in a) return 'tag' in b && a.tag.key === b.tag.key;
  if ('noteId' in a) return 'noteId' in b && a.noteId === b.noteId;
  return 'authorId' in b && a.authorId === b.authorId;
}

const newestFirst = (a: Date, b: Date): number => b.getTime() - a.getTime();

/** 文字コードの順（PostgreSQL の collate "C" と同じ） */
const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
