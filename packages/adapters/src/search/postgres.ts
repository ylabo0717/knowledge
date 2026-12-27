import {
  identifierBoundaries,
  type SearchAttachment,
  type SearchDocument,
  type SearchFilter,
  type SearchIndex,
  type SearchPage,
  type SearchQuery,
  tagKeyText,
  wholeTermPattern,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, desc, eq, inArray, or, type SQL, type SQLWrapper, sql } from 'drizzle-orm';

const { searchAttachments, searchDocuments, users } = schema;

/**
 * 検索の絞り込み（SearchFilter）を、search_documents の列の条件にする。全文検索と意味検索が、上限を切る前に where で使う。
 * 持ち主のユーザー名での絞り込みだけ、すべてのモジュールが参照する users を読む
 */
export function searchFilter(db: Db, q: SearchFilter): SQL | undefined {
  return and(
    // 索引にはゴミ箱のノートを入れないので、isListedFor のうち公開範囲・読める人・持ち主だけを見る
    or(
      eq(searchDocuments.visibility, 'public'),
      eq(searchDocuments.ownerId, q.readableBy),
      and(
        eq(searchDocuments.visibility, 'restricted'),
        sql`${q.readableBy}::uuid = any(${searchDocuments.readerIds})`,
      ),
    ),
    q.ownerHandle === undefined
      ? undefined
      : inArray(
          searchDocuments.ownerId,
          db.select({ id: users.id }).from(users).where(eq(users.handle, q.ownerHandle)),
        ),
    q.tag === undefined
      ? undefined
      : sql`${tagKeyText(q.tag)}::text = any(${searchDocuments.tagKeys})`,
    q.updatedSince === undefined
      ? undefined
      : sql`${searchDocuments.updatedAt} >= ${q.updatedSince.toISOString()}::timestamptz`,
    // ブックマークの中を探すときの ID の集合。件数によらず 1 つの配列の値で送る（値の数の上限に当たらない）
    q.noteIds === undefined
      ? undefined
      : sql`${searchDocuments.noteId} = any(${sql.param(q.noteIds)}::uuid[])`,
    q.excludeAiGenerated ? eq(searchDocuments.aiGenerated, false) : undefined,
  );
}

/**
 * 列が語を含むかの条件を作る関数（中核の termMatcher と同じ照合）。likequery（pg_bigm）が語の % _ \ をエスケープし、前後に % を付ける。
 * 索引は lower() に張ってあるので、語ごとの like で索引の候補を絞る。wholeIdentifiers で語の頭か終わりが識別子なら、like に加えて
 * 識別子全体の照合（wholeTermPattern の正規表現。英字の大小を区別しない ~*）を and で足す（like で絞った行だけを確かめ直す）
 */
export function termIn(
  q: Pick<SearchQuery, 'wholeIdentifiers'>,
): (column: SQLWrapper, term: string) => SQL {
  return (column, term) => {
    const like = sql`lower(${column}) like likequery(lower(${term}::text))`;
    if (q.wholeIdentifiers !== true) return like;
    const { before, after } = identifierBoundaries(term);
    if (before === '' && after === '') return like;
    return sql`(${like} and ${column} ~* ${wholeTermPattern(term)})`;
  };
}

/**
 * 全文検索の索引。検索のモジュールが持つテーブル（search_documents と、添付ファイルの文字の search_attachments）を pg_bigm で探す。
 * 絞り込みは searchFilter
 */
export class PostgresSearchIndex implements SearchIndex {
  constructor(private readonly db: Db) {}

  async upsert(document: SearchDocument): Promise<void> {
    const row = { ...document, tagKeys: document.tagKeys.map(tagKeyText) };
    const { noteId: _noteId, ...columns } = row;
    await this.db
      .insert(searchDocuments)
      .values(row)
      .onConflictDoUpdate({ target: searchDocuments.noteId, set: columns });
  }

  async remove(noteId: string): Promise<void> {
    await this.db.delete(searchDocuments).where(eq(searchDocuments.noteId, noteId));
  }

  async upsertAttachment(attachment: SearchAttachment): Promise<void> {
    const { attachmentId: _attachmentId, ...columns } = attachment;
    await this.db
      .insert(searchAttachments)
      .values(attachment)
      .onConflictDoUpdate({ target: searchAttachments.attachmentId, set: columns });
  }

  async removeAttachment(attachmentId: string): Promise<void> {
    await this.db.delete(searchAttachments).where(eq(searchAttachments.attachmentId, attachmentId));
  }

  async search(q: SearchQuery): Promise<SearchPage> {
    const { after } = q;
    const has = termIn(q);
    const inTitle = sql<boolean>`(${sql.join(
      q.terms.map((term) => has(searchDocuments.title, term)),
      sql` and `,
    )})`;
    const matchesFile = (term: string) =>
      sql`(${has(searchAttachments.text, term)} or ${has(sql`normalize(${searchAttachments.filename}, NFC)`, term)})`;
    // withAttachments なら、語ごとの「タイトルか本文」に「その語を名前か文字に含む添付ファイルのどれかを attachment_ids に持つ」を or で足す。
    // 添付ファイルの ID の配列は語ごとに 1 回だけ作り、attachment_ids の GIN の索引で重なり（&&）を引く
    const inAttachment = (term: string) =>
      sql` or ${searchDocuments.attachmentIds} && array(select ${searchAttachments.attachmentId} from ${searchAttachments} where ${matchesFile(term)})`;
    const found =
      q.target === 'title'
        ? inTitle
        : sql.join(
            q.terms.map(
              (term) =>
                sql`(${has(searchDocuments.title, term)} or ${has(searchDocuments.body, term)}${q.target === 'withAttachments' ? inAttachment(term) : sql``})`,
            ),
            sql` and `,
          );
    // 一致順はすべての語をタイトルに含むもの、書いた人が古いとしていないものを先に並べる。更新順は更新日時と ID だけで並べ、位置の titleMatch と outdated はいつも false
    const byRelevance = q.sort === 'relevance';
    const current = sql<boolean>`not ${searchDocuments.outdated}`;
    // 続きがあるかを知るために 1 件多く読む
    const rows = await this.db
      .select({
        noteId: searchDocuments.noteId,
        revision: searchDocuments.revision,
        body: searchDocuments.body,
        headings: searchDocuments.headings,
        attachmentIds: searchDocuments.attachmentIds,
        titleMatch: byRelevance ? inTitle : sql<boolean>`false`,
        outdated: byRelevance ? searchDocuments.outdated : sql<boolean>`false`,
        updatedAt: searchDocuments.updatedAt,
      })
      .from(searchDocuments)
      .where(
        and(
          found,
          searchFilter(this.db, q),
          after === undefined
            ? undefined
            : byRelevance
              ? sql`(${inTitle}, ${current}, ${searchDocuments.updatedAt}, ${searchDocuments.noteId}) < (${after.titleMatch}::boolean, ${!after.outdated}::boolean, ${after.updatedAt.toISOString()}::timestamptz, ${after.id}::uuid)`
              : sql`(${searchDocuments.updatedAt}, ${searchDocuments.noteId}) < (${after.updatedAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
        ),
      )
      .orderBy(
        ...(byRelevance ? [desc(inTitle), desc(current)] : []),
        desc(searchDocuments.updatedAt),
        desc(searchDocuments.noteId),
      )
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    const attachments =
      q.target === 'withAttachments'
        ? await this.matchingAttachments(
            page.flatMap((row) => row.attachmentIds),
            q.terms.map(matchesFile),
          )
        : new Map<string, SearchAttachment>();
    return {
      hits: page.map(({ noteId, revision, body, headings, attachmentIds }) => ({
        noteId,
        revision,
        body,
        headings,
        attachments: attachmentIds.flatMap((id) => {
          const attachment = attachments.get(id);
          return attachment === undefined ? [] : [attachment];
        }),
      })),
      next:
        rows.length > q.limit && last
          ? {
              titleMatch: last.titleMatch,
              outdated: last.outdated,
              updatedAt: last.updatedAt,
              id: last.noteId,
            }
          : null,
    };
  }

  /** ids の添付ファイルのうち、どれかの語を名前か文字に含む（terms はその条件）ものを、添付ファイルの ID で引けるようにして返す */
  private async matchingAttachments(
    ids: string[],
    terms: SQL[],
  ): Promise<Map<string, SearchAttachment>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select()
      .from(searchAttachments)
      .where(and(inArray(searchAttachments.attachmentId, [...new Set(ids)]), or(...terms)));
    return new Map(rows.map((row) => [row.attachmentId, row]));
  }
}
