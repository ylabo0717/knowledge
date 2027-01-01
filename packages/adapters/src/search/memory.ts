import {
  attachmentSearchFields,
  type ErrorCodePage,
  type ErrorCodeQuery,
  isListedFor,
  type SearchAttachment,
  type SearchCursor,
  type SearchDocument,
  type SearchFilter,
  type SearchIndex,
  type SearchPage,
  type SearchQuery,
  termMatcher,
} from '@knowledge/core';
import type { MemoryUserRepository } from '../users/memory.js';

/** メモリーに持つ全文検索の索引。テストや手元の試行で使う。持ち主のユーザー名はユーザーの表から引く */
export class MemorySearchIndex implements SearchIndex {
  private readonly documents = new Map<string, SearchDocument>();
  private readonly attachments = new Map<string, SearchAttachment>();

  constructor(private readonly users: MemoryUserRepository) {}

  async upsert(document: SearchDocument): Promise<void> {
    this.documents.set(document.noteId, {
      ...document,
      readerIds: [...document.readerIds],
      headings: [...document.headings],
      tagKeys: [...document.tagKeys],
      attachmentIds: [...document.attachmentIds],
      errorCodes: [...document.errorCodes],
    });
  }

  async upsertAttachment(attachment: SearchAttachment): Promise<void> {
    this.attachments.set(attachment.attachmentId, { ...attachment });
  }

  async removeAttachment(attachmentId: string): Promise<void> {
    this.attachments.delete(attachmentId);
  }

  async remove(noteId: string): Promise<void> {
    this.documents.delete(noteId);
  }

  /** 索引に入れたノートの内容。同じ検索のモジュールの意味検索の索引（MemorySemanticIndex）が読む */
  document(noteId: string): SearchDocument | undefined {
    return this.documents.get(noteId);
  }

  /** 索引に入れた添付ファイルの文字 */
  attachment(attachmentId: string): SearchAttachment | undefined {
    return this.attachments.get(attachmentId);
  }

  /** 索引に入れたノートのどれかに付いた添付ファイル。意味検索の索引が、埋め込みを作る対象にする */
  listedAttachments(): SearchAttachment[] {
    const listed = new Set([...this.documents.values()].flatMap((d) => d.attachmentIds));
    return [...this.attachments.values()].filter(({ attachmentId }) => listed.has(attachmentId));
  }

  /** 索引に入れたノートの ID。意味検索の索引が、世代を作り始めるときにすべて予約する */
  noteIds(): string[] {
    return [...this.documents.keys()];
  }

  /** 索引に入れたノートが絞り込み（SearchFilter）に合うか。全文検索と意味検索が、上限を切る前に使う */
  matchesFilter(d: SearchDocument, q: SearchFilter): boolean {
    return (
      (q.updatedSince === undefined || d.updatedAt >= q.updatedSince) &&
      (q.noteIds === undefined || q.noteIds.includes(d.noteId)) &&
      // 索引には公開したノートだけを入れ、ゴミ箱のノートは入れない
      isListedFor(
        {
          ownerId: d.ownerId,
          visibility: d.visibility,
          readerIds: d.readerIds,
          // 索引の readerIds には共同編集者も入っている
          coEditorIds: [],
          deletedAt: null,
          published: true,
        },
        q.readableBy,
      ) &&
      (q.ownerHandle === undefined || this.users.owner(d.ownerId)?.handle === q.ownerHandle) &&
      (q.tag === undefined || d.tagKeys.includes(q.tag)) &&
      !(q.excludeAiGenerated && d.aiGenerated)
    );
  }

  async findByErrorCode(q: ErrorCodeQuery): Promise<ErrorCodePage> {
    const inTitle = termMatcher(q.code, true);
    const matched = [...this.documents.values()]
      .filter(
        (d) =>
          d.errorCodes.includes(q.code) &&
          !q.excluding.includes(d.noteId) &&
          (q.anyTagOf?.some((tag) => d.tagKeys.includes(tag)) ?? true) &&
          this.matchesFilter(d, q),
      )
      .map((d) => ({
        noteId: d.noteId,
        revision: d.revision,
        position: {
          titleMatch: inTitle(d.title.toLowerCase()),
          outdated: d.outdated,
          updatedAt: d.updatedAt,
          id: d.noteId,
        },
      }))
      .filter(({ position }) => q.after === undefined || ranked(q.after, position) < 0)
      .toSorted((a, b) => ranked(a.position, b.position));
    const page = matched.slice(0, q.limit);
    return {
      hits: page.map(({ noteId, revision }) => ({ noteId, revision })),
      next: matched.length > q.limit ? (page.at(-1)?.position ?? null) : null,
    };
  }

  async search(q: SearchQuery): Promise<SearchPage> {
    // 中核の照合（termMatcher）は小文字にそろえた文字で確かめる
    const terms = q.terms.map((term) => termMatcher(term, q.wholeIdentifiers ?? false));
    const matched = [...this.documents.values()]
      .flatMap((d) => {
        const title = d.title.toLowerCase();
        const body = d.body.toLowerCase();
        const attachments: SearchAttachment[] = [];
        const fields: string[] = [];
        if (q.target === 'withAttachments') {
          for (const id of d.attachmentIds) {
            const attachment = this.attachments.get(id);
            if (!attachment) continue;
            const values = attachmentSearchFields(attachment);
            if (!terms.some((has) => values.some(has))) continue;
            attachments.push({ ...attachment });
            fields.push(...values);
          }
        }
        const inTitle = terms.every((has) => has(title));
        const position: SearchCursor = {
          // 更新順ではタイトルに含むかと、古いかで並べない
          titleMatch: q.sort === 'relevance' && inTitle,
          outdated: q.sort === 'relevance' && d.outdated,
          updatedAt: d.updatedAt,
          id: d.noteId,
        };
        const found =
          (q.target === 'title'
            ? inTitle
            : terms.every((has) => has(title) || has(body) || fields.some(has))) &&
          this.matchesFilter(d, q) &&
          (q.after === undefined || ranked(q.after, position) < 0);
        return found
          ? [
              {
                position,
                hit: {
                  noteId: d.noteId,
                  revision: d.revision,
                  body: d.body,
                  headings: d.headings,
                  attachments,
                },
              },
            ]
          : [];
      })
      .toSorted((a, b) => ranked(a.position, b.position));
    const page = matched.slice(0, q.limit);
    const last = page.at(-1);
    return {
      hits: page.map((m) => m.hit),
      next: matched.length > q.limit && last ? last.position : null,
    };
  }
}

/**
 * 検索の並び（一致順ならすべての語をタイトルに含むものが先、書いた人が古いとしていないものが先、更新日時の新しい順、ID の大きい順）で、a が b より前なら負、後ろなら正。
 * 更新順の位置は titleMatch と outdated がいつも false なので、同じ比べ方で更新順になる
 */
const ranked = (a: SearchCursor, b: SearchCursor): number =>
  Number(b.titleMatch) - Number(a.titleMatch) ||
  Number(a.outdated) - Number(b.outdated) ||
  b.updatedAt.getTime() - a.updatedAt.getTime() ||
  (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
