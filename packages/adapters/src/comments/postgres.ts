import {
  type Attachment,
  attachmentIdsIn,
  attachmentPath,
  type CommentAddResult,
  type CommentEdit,
  type CommentEditResult,
  type CommentHead,
  type CommentPlace,
  type CommentQuote,
  type CommentRepository,
  type DayCount,
  FILE_ID_PATTERN,
  type KeyedComment,
  LINK_CARD_SLOT,
  type LikeState,
  type NewComment,
  type StoredComment,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  like,
  max,
  type SQL,
  sql,
} from 'drizzle-orm';
import { keepAttachments } from '../attachments/postgres.js';
import { isUuid } from '../ids/uuidv7.js';
import { outboxRow } from '../outbox/postgres.js';
import { type OwnerRow, ownerColumns, toOwner } from '../users/owner.js';
import { commentVersion } from './version.js';

const { commentLikes, comments, outboxEvents, users } = schema;

/** コメントを読む列。書いた人は、すべてのモジュールが参照する users から引く */
const columns = {
  id: comments.id,
  noteId: comments.noteId,
  parentId: comments.parentId,
  author: ownerColumns,
  authorType: comments.authorType,
  body: comments.body,
  html: comments.html,
  mentionedUserIds: comments.mentionedUserIds,
  quoteExact: comments.quoteExact,
  quotePrefix: comments.quotePrefix,
  quoteSuffix: comments.quoteSuffix,
  quoteRevision: comments.quoteRevision,
  quoteStart: comments.quoteStart,
  quoteStrikes: comments.quoteStrikes,
  createdAt: comments.createdAt,
  version: comments.version,
  editedAt: comments.editedAt,
  deletedAt: comments.deletedAt,
};

/** 本文から選んだ文の列。選んでいなければ、どれも null */
type QuoteColumns = Pick<
  typeof comments.$inferSelect,
  'quoteExact' | 'quotePrefix' | 'quoteSuffix' | 'quoteRevision' | 'quoteStart' | 'quoteStrikes'
>;

type HeadRow = Omit<CommentHead, 'author' | 'quote'> &
  QuoteColumns & {
    author: OwnerRow;
  };

const quoteColumns = (quote: CommentQuote | null): QuoteColumns => ({
  quoteExact: quote?.exact ?? null,
  quotePrefix: quote?.prefix ?? null,
  quoteSuffix: quote?.suffix ?? null,
  quoteRevision: quote?.revision ?? null,
  quoteStart: quote?.start ?? null,
  quoteStrikes: quote?.strikes ?? null,
});

const toHead = ({
  author,
  quoteExact: exact,
  quotePrefix: prefix,
  quoteSuffix: suffix,
  quoteRevision: revision,
  quoteStart: start,
  quoteStrikes: strikes,
  ...row
}: HeadRow): CommentHead => ({
  ...row,
  author: toOwner(author),
  // 必須の4列は全部入っているか全部 null（制約 comments_quote_whole）
  quote:
    exact === null || prefix === null || suffix === null || revision === null
      ? null
      : {
          exact,
          prefix,
          suffix,
          revision,
          ...(start === null ? {} : { start }),
          ...(strikes === null ? {} : { strikes }),
        },
});

const toStored = ({ html, ...row }: HeadRow & Pick<StoredComment, 'html'>): StoredComment => ({
  ...toHead(row),
  html,
});

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** where に合うコメントを、作成日時の古い順（同じなら ID の小さい順）に読む */
async function select(db: Db | Tx, where: SQL | undefined): Promise<StoredComment[]> {
  const rows = await db
    .select(columns)
    .from(comments)
    .innerJoin(users, eq(users.id, comments.authorId))
    .where(where)
    .orderBy(asc(comments.createdAt), asc(comments.id));
  return rows.map(toStored);
}

/** authorId が Idempotency-Key の key を付けて書いたコメントと、その指紋。なければ null */
async function selectKeyed(
  db: Db | Tx,
  authorId: string,
  key: string,
): Promise<KeyedComment | null> {
  const [row] = await db
    .select({ ...columns, fingerprint: comments.idempotencyFingerprint })
    .from(comments)
    .innerJoin(users, eq(users.id, comments.authorId))
    .where(and(eq(comments.authorId, authorId), eq(comments.idempotencyKey, key)));
  if (row === undefined) return null;
  const { fingerprint, ...comment } = row;
  if (fingerprint === null) throw new Error(`コメント ${comment.id} の鍵に指紋がない`);
  return { fingerprint, comment: toStored(comment) };
}

/** ノートをロックしたあとに呼ぶ。追加はノートのロックで、編集と削除はここの行ロックで待たせる */
export async function lockCommentVersion(tx: Tx, noteId: string): Promise<string> {
  return commentVersion(await versionRows(tx, noteId).for('share'));
}

const versionRows = (db: Db | Tx, noteId: string) =>
  db
    .select({
      id: comments.id,
      version: comments.version,
      bodyHash: sql<string>`encode(sha256(convert_to(${comments.body}, 'UTF8')), 'hex')`,
    })
    .from(comments)
    .where(and(eq(comments.noteId, noteId), isNull(comments.deletedAt)));

/** コメント。反応のモジュールが持つテーブル（comments と comment_likes）を読み書きし、書いた人だけ users から読む。イベントは共通のアウトボックスに書く */
export class PostgresCommentRepository implements CommentRepository {
  constructor(private readonly db: Db) {}

  /**
   * コメントと、コメントを書いたイベント（アウトボックス）を 1 つのトランザクションで書き、書いたコメントも同じトランザクションで読む。
   * 終えてから読み直すと、その間にほかの画面が編集・削除した内容が混ざる
   */
  async add({ at, idempotency, quote, ...comment }: NewComment): Promise<CommentAddResult> {
    return this.db.transaction(async (tx): Promise<CommentAddResult> => {
      // 公開範囲の変更がコメントを照合してから書き終わるまで、新しい行が増えないようにする（lockNote と競合する）
      await tx
        .select({ id: schema.notes.id })
        .from(schema.notes)
        .where(eq(schema.notes.id, comment.noteId))
        .for('share');
      if (comment.parentId !== null) {
        // 書き終えるまで消されないように、外部キーの先の返信先を押さえてから書く
        const parent = await tx
          .select({ id: comments.id })
          .from(comments)
          .where(eq(comments.id, comment.parentId))
          .for('key share');
        if (parent.length === 0) return { kind: 'parent_gone' };
      }
      // 同じ人の同じ key の行があれば入れない。その行を書いているトランザクションがまだ終わっていなければ、
      // 終わるのを待ってから決めるので、同時に届いた投稿も 1 つになる
      const inserted = await tx
        .insert(comments)
        .values({
          ...comment,
          ...quoteColumns(quote),
          idempotencyKey: idempotency?.key ?? null,
          idempotencyFingerprint: idempotency?.fingerprint ?? null,
          createdAt: at,
        })
        .onConflictDoNothing({ target: [comments.authorId, comments.idempotencyKey] })
        .returning({ id: comments.id });
      if (inserted.length === 0) {
        const existing = idempotency && (await selectKeyed(tx, comment.authorId, idempotency.key));
        if (!existing)
          throw new Error(
            `コメント ${comment.id} を書けず、同じ Idempotency-Key のコメントも見つかりませんでした`,
          );
        return { kind: 'exists', ...existing };
      }
      await keepAttachments(tx, attachmentIdsIn(comment.body));
      await tx
        .insert(outboxEvents)
        .values(
          outboxRow({ type: 'comment.posted', noteId: comment.noteId, commentId: comment.id }),
        );
      const [added] = await select(tx, eq(comments.id, comment.id));
      if (added === undefined)
        throw new Error(`コメントを書いた人（${comment.authorId}）が users にいない`);
      return { kind: 'added', comment: added };
    });
  }

  async findByIdempotencyKey(authorId: string, key: string): Promise<KeyedComment | null> {
    return selectKeyed(this.db, authorId, key);
  }

  async findById(id: string): Promise<StoredComment | null> {
    if (!isUuid(id)) return null;
    const [row] = await select(this.db, eq(comments.id, id));
    return row ?? null;
  }

  async findMany(ids: string[]): Promise<StoredComment[]> {
    const valid = ids.filter(isUuid);
    return valid.length === 0 ? [] : select(this.db, inArray(comments.id, valid));
  }

  async findHeads(ids: string[], length: number): Promise<CommentHead[]> {
    const valid = ids.filter(isUuid);
    if (valid.length === 0) return [];
    const { html: _, ...rest } = columns;
    const rows = await this.db
      .select({ ...rest, body: sql<string>`left(${comments.body}, ${length})` })
      .from(comments)
      .innerJoin(users, eq(users.id, comments.authorId))
      .where(inArray(comments.id, valid));
    return rows.map(toHead);
  }

  async listPlaces(noteId: string): Promise<CommentPlace[]> {
    if (!isUuid(noteId)) return [];
    // octet_length は、行の外に置かれた長い本文を読まずに答える
    return this.db
      .select({
        id: comments.id,
        parentId: comments.parentId,
        deleted: sql<boolean>`${comments.deletedAt} is not null`,
        size: sql<number>`octet_length(${comments.body}) + octet_length(${comments.html})`,
      })
      .from(comments)
      .where(eq(comments.noteId, noteId))
      .orderBy(asc(comments.createdAt), asc(comments.id));
  }

  async versionOf(noteId: string): Promise<string> {
    return commentVersion(isUuid(noteId) ? await versionRows(this.db, noteId) : []);
  }

  async listHtmlWithLinkCards(noteId: string, limit: number): Promise<string[]> {
    const rows = await this.db
      .select({ html: comments.html })
      .from(comments)
      .where(
        and(
          eq(comments.noteId, noteId),
          isNull(comments.deletedAt),
          like(comments.html, `%${LINK_CARD_SLOT}%`),
        ),
      )
      .orderBy(asc(comments.createdAt), asc(comments.id))
      .limit(limit);
    return rows.map(({ html }) => html);
  }

  /**
   * 書き換えた行は、トランザクションを終えるまでほかの画面から書けないので、同じトランザクションで読めば自分が書いた内容になる。
   * 版は書き換える文の条件で照合する。先に読んで比べると、比べてから書くまでの間にほかの画面が書き直せる
   */
  async edit(
    id: string,
    { at, baseVersion, ...edit }: CommentEdit,
  ): Promise<CommentEditResult | null> {
    if (!isUuid(id)) return null;
    const { version, deletedAt } = comments;
    return this.db.transaction(async (tx): Promise<CommentEditResult | null> => {
      const edited = await tx
        .update(comments)
        .set({ ...edit, editedAt: at, version: sql`${version} + 1` })
        .where(and(eq(comments.id, id), isNull(deletedAt), eq(version, baseVersion)))
        .returning({ id: comments.id });
      const [row] = await select(tx, and(eq(comments.id, id), isNull(deletedAt)));
      if (row === undefined) return null;
      if (edited.length === 0) return { kind: 'changed', current: row };
      await keepAttachments(tx, attachmentIdsIn(row.body));
      await tx
        .insert(outboxEvents)
        .values(outboxRow({ type: 'comment.edited', noteId: row.noteId, commentId: row.id }));
      return { kind: 'edited', comment: row };
    });
  }

  async softDelete(id: string, at: Date, baseVersion: number): Promise<'deleted' | 'changed'> {
    if (!isUuid(id)) return 'deleted';
    const live = and(eq(comments.id, id), isNull(comments.deletedAt));
    return this.db.transaction(async (tx) => {
      const [removed] = await tx
        .update(comments)
        .set({ body: '', html: '', mentionedUserIds: [], ...quoteColumns(null), deletedAt: at })
        .where(and(live, eq(comments.version, baseVersion)))
        .returning({ noteId: comments.noteId });
      if (removed !== undefined) {
        await tx
          .insert(outboxEvents)
          .values(outboxRow({ type: 'comment.deleted', noteId: removed.noteId, commentId: id }));
        return 'deleted';
      }
      // 削除の応答を受け取れずに送り直したときは成功にする。
      const [remaining] = await tx.select({ id: comments.id }).from(comments).where(live);
      return remaining ? 'changed' : 'deleted';
    });
  }

  async countHumanByDay(authorId: string, since: Date): Promise<DayCount[]> {
    // 日は中核の tokyoDay と同じく Asia/Tokyo の暦の日。書いた人と作成日時の索引（comments_author_created）で読む
    const day = sql<string>`to_char(${comments.createdAt} at time zone 'Asia/Tokyo', 'YYYY-MM-DD')`;
    return this.db
      .select({ day, count: count() })
      .from(comments)
      .where(
        and(
          eq(comments.authorId, authorId),
          eq(comments.authorType, 'human'),
          isNull(comments.deletedAt),
          gte(comments.createdAt, since),
        ),
      )
      .groupBy(day);
  }

  async noteIdsCommentedBy(authorId: string, limit: number): Promise<string[]> {
    const rows = await this.db
      .select({ noteId: comments.noteId })
      .from(comments)
      .where(
        and(
          eq(comments.authorId, authorId),
          eq(comments.authorType, 'human'),
          isNull(comments.deletedAt),
        ),
      )
      .groupBy(comments.noteId)
      .orderBy(desc(max(comments.createdAt)), desc(comments.noteId))
      .limit(limit);
    return rows.map((r) => r.noteId);
  }

  async countMany(noteIds: string[]): Promise<Map<string, number>> {
    if (noteIds.length === 0) return new Map();
    const rows = await this.db
      .select({ noteId: comments.noteId, count: count() })
      .from(comments)
      .where(and(inArray(comments.noteId, noteIds), isNull(comments.deletedAt)))
      .groupBy(comments.noteId);
    return new Map(rows.map((r) => [r.noteId, r.count]));
  }

  async noteIdsUsingAttachment({
    id,
    uploaderId,
  }: Pick<Attachment, 'id' | 'uploaderId'>): Promise<string[]> {
    if (!isUuid(id)) return [];
    // 本文の /files/{ID}/（attachmentIdsIn と同じ。ID は英数字とハイフンだけなので LIKE の特別な文字を含まない）。
    // 書いた人と作成日時の索引（comments_author_created）で、上げた人のコメントだけを見る
    const path = attachmentPath({ id: id.toLowerCase(), filename: '' });
    const rows = await this.db
      .selectDistinct({ noteId: comments.noteId })
      .from(comments)
      .where(
        and(
          eq(comments.authorId, uploaderId),
          isNull(comments.deletedAt),
          ilike(comments.body, `%${path}%`),
        ),
      );
    return rows.map((r) => r.noteId);
  }

  async usedAttachmentIds(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    // 本文の /files/{ID}/ の ID（attachmentIdsIn と同じ）。本文は長いことがあるので、DB の中で ID だけを取り出す
    const rows = await this.db.execute<{ id: string }>(sql`
      select distinct found.id
      from ${comments}, lateral (
        select lower(m[1])::uuid as id
        from regexp_matches(${comments.body}, ${FILE_ID_PATTERN}, 'gi') m
      ) found
      where ${comments.deletedAt} is null and ${comments.body} ilike '%/files/%'
        and ${inArray(sql`found.id`, ids)}`);
    return rows.map((r) => r.id);
  }

  /** いいねと、付いていなかったときはいいねを付けたイベント（アウトボックス）を 1 つのトランザクションで書く */
  async like({
    commentId,
    userId,
    at,
  }: {
    commentId: string;
    userId: string;
    at: Date;
  }): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      // 書き終えるまで消されないように、外部キーの先のコメントを押さえてから書く
      const [comment] = await tx
        .select({ noteId: comments.noteId })
        .from(comments)
        .where(and(eq(comments.id, commentId), isNull(comments.deletedAt)))
        .for('key share');
      if (comment === undefined) return false;
      const added = await tx
        .insert(commentLikes)
        .values({ commentId, userId, createdAt: at })
        .onConflictDoNothing()
        .returning({ commentId: commentLikes.commentId });
      if (added.length > 0) {
        const { noteId } = comment;
        await tx
          .insert(outboxEvents)
          .values(outboxRow({ type: 'comment.liked', noteId, commentId, userId }));
      }
      return true;
    });
  }

  async unlike(commentId: string, userId: string): Promise<void> {
    await this.db
      .delete(commentLikes)
      .where(and(eq(commentLikes.commentId, commentId), eq(commentLikes.userId, userId)));
  }

  async likesOf(commentIds: string[], userId: string): Promise<Map<string, LikeState>> {
    if (commentIds.length === 0) return new Map();
    const rows = await this.db
      .select({
        commentId: commentLikes.commentId,
        count: count(),
        liked: sql<boolean>`bool_or(${commentLikes.userId} = ${userId})`,
      })
      .from(commentLikes)
      .where(inArray(commentLikes.commentId, commentIds))
      .groupBy(commentLikes.commentId);
    return new Map(rows.map(({ commentId, ...likes }) => [commentId, likes]));
  }

  async removeAll(noteId: string): Promise<void> {
    await this.db.delete(comments).where(eq(comments.noteId, noteId));
  }
}
