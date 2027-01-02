import {
  type Attachment,
  type AttachmentWriter,
  type AuthorCount,
  type AuthorType,
  attachmentIdsIn,
  type Backlink,
  changedStatus,
  checkSuccessor,
  type DayCount,
  type Decided,
  type DiffStats,
  type DomainEvent,
  type DraftCursor,
  type DraftHead,
  type DraftListPage,
  type DraftListQuery,
  type DraftState,
  EMPTY_CONTENT,
  foldName,
  type IdempotencyKey,
  isBodyShownTo,
  isDraftShownTo,
  isListedFor,
  isMuted,
  isPublic,
  type LinkedNote,
  type LinkPreview,
  matchesSearch,
  type NewRevision,
  NOT_OUTDATED,
  type Note,
  type NoteAccessDecision,
  type NoteChange,
  type NoteCreation,
  type NoteCreationResult,
  type NoteCursor,
  type NoteDraft,
  type NoteForSuggestion,
  type NoteForUpdate,
  type NoteHeading,
  type NoteIdsQuery,
  type NoteLink,
  type NoteLinkRef,
  type NoteListFilter,
  type NoteListPage,
  type NoteListQuery,
  type NoteMention,
  type NoteOwner,
  type NotePublishDecision,
  type NoteRelation,
  type NoteRepository,
  type NoteStatus,
  type NoteSummary,
  type NoteTransfer,
  type NoteTransferRefusal,
  type NoteTrash,
  type NoteUpdateDecision,
  newAttachmentWriters,
  type OpenSession,
  type OpenSessionEntry,
  type OutdatedState,
  type OutgoingLink,
  type OwnNoteCounts,
  type PublicNote,
  type PublishedBody,
  type PublishedNote,
  type PublishedRelation,
  type RestrictedNote,
  type Revision,
  type RevisionScope,
  type RevisionSummary,
  type SessionClosing,
  type StatusChange,
  type SuccessorError,
  sameContent,
  sameRelations,
  selectedBooks,
  selectedNotes,
  type TagCountQuery,
  type TagKey,
  type TagNameCount,
  type TaskNote,
  type TaskNoteQuery,
  type TokenWrittenNote,
  type TrashedNote,
  tagKey,
  tagOf,
  tokyoDay,
  type Visibility,
  widensAudience,
  writtenIn,
} from '@knowledge/core';
import { canTransferOutline } from '../books/transfer.js';
import { memoryCommentVersion } from '../comments/memory.js';
import { isUuid, uuidV7Ids } from '../ids/uuidv7.js';
import { closeAppliedRow } from '../suggestions/apply-memory.js';
import { isActive, isActiveAdmin, type MemoryUserRepository } from '../users/memory.js';
import { draftCursor } from './draft-cursor.js';

/** 版。作った時点の下書きを写したもの */
interface RevisionRow extends Omit<Revision, 'author'> {
  id: string;
  authorId: string;
  tokenId: string | null;
  /** ほかの人に見せた版なら、1 つ前に見せた版から足した・消した文字数。見せていなければ null */
  shared: DiffStats | null;
  /** 公開したことのない版は null */
  renderedHtml: string | null;
}

/** メモリーに持つノートの行。notes と、版・公開中の版のリンクを 1 つにまとめたもの */
interface NoteRow {
  id: string;
  /** 通し番号 */
  number: number;
  ownerId: string;
  originalOwnerId: string;
  dailyDate: string | null;
  trashedDailyDate?: string;
  /** 下書き */
  title: string;
  tags: string[];
  emoji: string | null;
  aiGenerated: boolean;
  body: string;
  relations: NoteRelation[];
  visibility: Visibility;
  /** 読める人として指定した人の ID。visibility が restricted でなければ空 */
  readerIds: string[];
  /** 共同編集者の ID。非公開ノートでは空 */
  coEditorIds: string[];
  createdByType: AuthorType;
  lastEditedByType: AuthorType;
  version: number;
  sessionGeneration: number;
  session: OpenSession | null;
  /** 古い順 */
  revisions: RevisionRow[];
  /** 本文にファイルを書き入れた人（重なりなし） */
  attachmentWriters: AttachmentWriter[];
  /** 複製したとき、もとの下書きに書いていた人 */
  inheritedWriterIds: string[];
  /** 公開中の版と、公開するときに変換した HTML。まだ公開していなければ null */
  published: {
    revision: RevisionRow;
    renderedHtml: string;
    headings: NoteHeading[];
    /** 公開するときに本文から作った書き出し */
    excerpt: string;
    at: Date;
    /** 初めて公開した日時 */
    firstAt: Date;
    /** 公開中の版の本文の内部リンクのリンク先（重複なし）と、そのまわり */
    links: OutgoingLink[];
    /** 公開中の版の本文で呼んだ人（重複なし）と、呼んだ所の一文 */
    mentions: NoteMention[];
  } | null;
  lastFeedAt: Date | null;
  audienceWidenedAt: Date | null;
  /** 持ち主が一覧の先頭に留めているか */
  pinned: boolean;
  /** ほかのノートが付けた関係のうち、持ち主が外したもの */
  hiddenRelationIds: string[];
  acceptsComments: boolean;
  status: NoteStatus;
  successorId: string | null;
  trashGeneration: number;
  /** ゴミ箱に移したときの記録。ゴミ箱になければ null */
  trash: NoteTrash | null;
  /** 作成の要求の Idempotency-Key。持ち主ごとに一意 */
  idempotency: IdempotencyKey | null;
  createdAt: Date;
  updatedAt: Date;
}

/** listDrafts の state に当たるノートか */
function inDraftState(draft: NoteDraft, state: DraftState): boolean {
  const { publishedRevision, visibility, hasUnpublishedChanges } = draft;
  switch (state) {
    case 'drafts':
      return inDraftState(draft, 'unpublished') || inDraftState(draft, 'changed');
    case 'unpublished':
      return publishedRevision === null;
    case 'changed':
      return publishedRevision !== null && hasUnpublishedChanges;
    case 'public':
    case 'restricted':
    case 'private':
      return publishedRevision !== null && visibility === state;
    case 'all':
    case 'co_editing':
      return true;
  }
}

/** 版の内容にそろえた下書き */
const draftOf = (revision: RevisionRow) => ({
  title: revision.title,
  tags: [...revision.tags],
  emoji: revision.emoji,
  aiGenerated: revision.aiGenerated,
  body: revision.body,
  relations: structuredClone(revision.relations),
  lastEditedByType: revision.authorType,
});

/**
 * メモリーに持つノート。テストや手元の試行で使う。
 * 1 つのプロセスの中で、decide の前後に await を挟まないので、読み直しから書き込みまでがほかの操作と混ざらない
 */
export class MemoryNoteRepository implements NoteRepository {
  private readonly rows = new Map<string, NoteRow>();
  /** アウトボックスに記録したイベント（古い順） */
  readonly events: DomainEvent[] = [];
  /** 外部連携向けの変更履歴（書いた順） */
  private readonly changes: NoteChange[] = [];
  /** 最後に振った通し番号 */
  private lastNumber = 0;

  constructor(private readonly users: MemoryUserRepository) {}

  async create(c: NoteCreation): Promise<NoteCreationResult> {
    const key = c.idempotency?.key;
    const existing =
      key === undefined
        ? undefined
        : [...this.rows.values()].find(
            (r) => r.ownerId === c.ownerId && r.idempotency?.key === key,
          );
    if (existing?.idempotency) {
      return {
        kind: 'exists',
        fingerprint: existing.idempotency.fingerprint,
        draft: this.draftOf(existing),
        trashed: existing.trash !== null,
      };
    }
    if (c.dailyDate !== undefined) {
      const daily = [...this.rows.values()].find(
        (row) => row.ownerId === c.ownerId && row.dailyDate === c.dailyDate,
      );
      if (daily) return { kind: 'daily_exists', draft: this.draftOf(daily) };
    }
    const revision = c.history.kind === 'revision' ? c.history.revision : null;
    const draft = {
      title: c.title,
      tags: [...c.tags],
      emoji: c.emoji,
      aiGenerated: c.aiGenerated,
      body: c.body,
      relations: [],
    };
    this.lastNumber += 1;
    const row: NoteRow = {
      id: c.id,
      number: this.lastNumber,
      ownerId: c.ownerId,
      originalOwnerId: c.ownerId,
      dailyDate: c.dailyDate ?? null,
      ...draft,
      visibility: c.visibility,
      readerIds: [...c.readerIds],
      coEditorIds: [],
      createdByType: c.authorType,
      lastEditedByType: c.authorType,
      version: 0,
      session:
        c.history.kind === 'session'
          ? { editorId: c.ownerId, startedAt: c.at, lastEditedAt: c.at }
          : null,
      revisions: revision ? [revisionRow(revision, draft, c.at)] : [],
      attachmentWriters: [...c.attachmentWriters],
      inheritedWriterIds: [...c.inheritedWriterIds],
      published: null,
      lastFeedAt: null,
      audienceWidenedAt: null,
      pinned: false,
      hiddenRelationIds: [],
      acceptsComments: true,
      ...NOT_OUTDATED,
      sessionGeneration: 0,
      trashGeneration: 0,
      trash: null,
      idempotency: c.idempotency,
      createdAt: c.at,
      updatedAt: c.at,
    };
    for (const file of attachmentIdsIn(c.body)) this.users.storageCleanups.unusedSince.delete(file);
    this.rows.set(c.id, row);
    this.events.push(...c.events);
    return { kind: 'created', draft: this.draftOf(row) };
  }

  async findById(id: string): Promise<Note | null> {
    const row = this.lock(id);
    const summary = row && this.summaryOf(row);
    if (!row?.published || !summary) return null;
    const { revision, renderedHtml, headings } = row.published;
    return {
      ...summary,
      published: true,
      body: revision.body,
      renderedHtml,
      headings,
      revision: revision.number,
      ...(row.originalOwnerId !== row.ownerId ? { inherited: true } : {}),
      firstPublishedAt: row.published.firstAt,
      deletedAt: row.trash?.deletedAt ?? null,
      acceptsComments: row.acceptsComments,
      successorId: row.successorId,
      readerIds: [...row.readerIds],
      coEditorIds: [...row.coEditorIds],
    };
  }

  async findDraft(id: string): Promise<NoteDraft | null> {
    const row = this.lock(id);
    return row ? this.draftOf(row) : null;
  }

  async findDraftHead(id: string): Promise<DraftHead | null> {
    const row = this.lock(id);
    if (!row) return null;
    const { title, ownerId, coEditors, deletedAt } = this.draftOf(row);
    return { id: row.id, number: row.number, title, ownerId, coEditors, deletedAt };
  }

  /** 持ち主が指定した人（読める人か共同編集者）。ユーザー名の順 */
  private peopleOf(ids: string[]): NoteOwner[] {
    return ids
      .flatMap((id) => this.users.owner(id) ?? [])
      .toSorted((a, b) => (a.handle < b.handle ? -1 : 1));
  }

  private editingOf({ session, sessionGeneration }: NoteRow): NoteDraft['editing'] {
    const editor = session && this.users.owner(session.editorId);
    if (!editor) return null;
    return {
      generation: sessionGeneration,
      editor,
      startedAt: session.startedAt,
      lastEditedAt: session.lastEditedAt,
    };
  }

  private forUpdate(row: NoteRow): NoteForUpdate {
    return {
      ...forUpdate(row),
      readers: this.peopleOf(row.readerIds),
      coEditors: this.peopleOf(row.coEditorIds),
    };
  }

  private draftOf(row: NoteRow): NoteDraft {
    // 中核の publishNote と同じ決まり。公開したことがあれば内容がすべて同じかを比べ、なければ書いたものがあるか
    const hasUnpublishedChanges =
      row.published === null
        ? row.session !== null || row.revisions.length > 0
        : !sameContent(row, row.published.revision);
    return {
      trashGeneration: row.trashGeneration,
      id: row.id,
      ownerId: row.ownerId,
      ...(row.originalOwnerId !== row.ownerId ? { inherited: true } : {}),
      visibility: row.visibility,
      readers: this.peopleOf(row.readerIds),
      coEditors: this.peopleOf(row.coEditorIds),
      editing: this.editingOf(row),
      deletedAt: row.trash?.deletedAt ?? null,
      title: row.title,
      tags: [...row.tags],
      emoji: row.emoji,
      aiGenerated: row.aiGenerated,
      body: row.body,
      relations: structuredClone(row.relations),
      version: row.version,
      publishedRevision: row.published?.revision.number ?? null,
      hasUnpublishedChanges,
      hasUnpublishedAgentEdits:
        hasUnpublishedChanges &&
        (row.revisions.at(-1)?.agentRevision ?? 0) > (row.published?.revision.number ?? 0),
      relationsChanged: !sameRelations(row.relations, row.published?.revision.relations ?? []),
      pinned: row.pinned,
      acceptsComments: row.acceptsComments,
      status: row.status,
      createdByType: row.createdByType,
      lastEditedByType: row.lastEditedByType,
      updatedAt: row.updatedAt,
    };
  }

  async list(q: NoteListQuery): Promise<NoteListPage> {
    const { after } = q;
    const matched = this.listed(q).filter(
      (note) => after === undefined || newestFirst(after, note) < 0,
    );
    const notes = matched.slice(0, q.limit);
    const last = notes.at(-1);
    return {
      notes,
      next: matched.length > q.limit && last ? { updatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  async listIds(q: NoteIdsQuery): Promise<string[]> {
    const until = q.sharedUntil;
    return this.listed(q)
      .filter((note) => until === undefined || this.lastShared(note) <= until)
      .slice(0, q.limit)
      .map((note) => note.id);
  }

  /** 公開したか、読める人を増やした日時のうち、あとのほう */
  private lastShared({ id, updatedAt }: NoteSummary): Date {
    const widened = this.rows.get(id)?.audienceWidenedAt;
    return widened && widened > updatedAt ? widened : updatedAt;
  }

  /** 絞り込んだノートの見出しを、一覧の並びで返す */
  private listed(q: NoteListFilter): NoteSummary[] {
    return [...this.rows.values()]
      .flatMap((row) => this.listedSummary(row, q.readableBy) ?? [])
      .filter(
        (note) =>
          (q.noteIds === undefined || q.noteIds.includes(note.id)) &&
          (!q.publishedOnly || note.published) &&
          (!q.publicOnly || note.visibility === 'public') &&
          (q.ownerHandle === undefined || note.owner.handle === q.ownerHandle) &&
          (q.tag === undefined || tagKeysOf(note).includes(q.tag)) &&
          (q.followed === undefined ||
            q.followed.ownerIds.includes(note.owner.id) ||
            tagKeysOf(note).some((key) => q.followed?.tags.includes(key))) &&
          (q.muted === undefined || !isMuted(note, { userId: q.readableBy }, q.muted)) &&
          (q.unread === undefined ||
            (note.owner.id !== q.readableBy &&
              !q.unread.readNoteIds.includes(note.id) &&
              this.lastShared(note) >= q.unread.since)) &&
          (q.updatedSince === undefined || note.updatedAt >= q.updatedSince) &&
          !(q.excludeAiGenerated && note.aiGenerated),
      )
      .toSorted(newestFirst);
  }

  async listDrafts(q: DraftListQuery): Promise<DraftListPage> {
    const { after } = q;
    const order = (a: DraftCursor, b: DraftCursor) =>
      (q.pinnedFirst ? Number(b.pinned ?? false) - Number(a.pinned ?? false) : 0) ||
      newestFirst(a, b);
    const matched = (await Promise.all([...this.rows.keys()].map((id) => this.findDraft(id))))
      .filter(
        (draft): draft is NoteDraft =>
          draft !== null &&
          (q.state === 'co_editing'
            ? draft.coEditors.some((person) => person.id === q.userId)
            : draft.ownerId === q.userId) &&
          draft.deletedAt === null &&
          inDraftState(draft, q.state ?? 'drafts') &&
          (q.tag === undefined || tagKeysOf(draft).includes(q.tag)) &&
          (q.title === undefined || draft.title === q.title) &&
          matchesSearch(
            { ...draft, attachments: [] },
            { terms: q.terms ?? [], target: 'any', wholeIdentifiers: q.wholeIdentifiers },
          ) &&
          (q.dailyDate === undefined ||
            (draft.ownerId === q.userId && this.rows.get(draft.id)?.dailyDate === q.dailyDate)) &&
          (after === undefined || order(after, draft) < 0),
      )
      .toSorted(order);
    const drafts = matched.slice(0, q.limit).flatMap((draft) => {
      const row = this.rows.get(draft.id);
      if (row === undefined) return [];
      const { number, dailyDate } = row;
      const own = dailyDate && draft.ownerId === q.userId;
      return { ...draft, number, ...(own ? { dailyDate } : {}) };
    });
    const last = drafts.at(-1);
    return {
      drafts,
      next: matched.length > q.limit && last ? draftCursor(last, q) : null,
    };
  }

  async listTaskNotes({
    userId,
    assigned,
    tag,
    after,
    limit,
  }: TaskNoteQuery): Promise<{ notes: TaskNote[]; next: NoteCursor | null }> {
    const found: TaskNote[] = [];
    for (const row of this.rows.values()) {
      const draft = await this.findDraft(row.id);
      if (!draft || draft.deletedAt !== null) continue;
      const own = draft.ownerId === userId;
      const writes = own || draft.coEditors.some((person) => person.id === userId);
      const summary = this.listedSummary(row, userId);
      const called = summary && row.published?.mentions.some((m) => m.userId === userId);
      if (!own && !(assigned && (writes || called))) continue;
      if (tag !== undefined && !tagKeysOf(draft).includes(tag)) continue;
      const shown = writes ? draft : row.published?.revision;
      const [owner] = this.peopleOf([draft.ownerId]);
      if (!owner || !shown?.body.includes('[ ]')) continue;
      found.push({
        id: row.id,
        owner,
        title: shown.title,
        tags: [...shown.tags],
        body: shown.body,
        version: writes ? draft.version : null,
        published: row.published !== null && draft.visibility !== 'private',
        updatedAt: writes || !summary ? draft.updatedAt : summary.updatedAt,
      });
    }
    const matched = found
      .filter((note) => after === undefined || newestFirst(after, note) < 0)
      .toSorted(newestFirst);
    const page = matched.slice(0, limit);
    const last = page.at(-1);
    return {
      notes: page,
      next: matched.length > limit && last ? { updatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  async listOwnDraftsAfter(
    ownerId: string,
    afterId: string | null,
    limit: number,
    ids?: string[],
  ): Promise<NoteDraft[]> {
    const selected = ids && new Set(ids);
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.ownerId === ownerId &&
          row.trash === null &&
          (afterId === null || row.id > afterId) &&
          (!selected || selected.has(row.id)),
      )
      .toSorted((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit)
      .map((row) => this.draftOf(row));
  }

  async listOwnRestricted(ownerId: string, limit: number): Promise<RestrictedNote[]> {
    return [...this.rows.values()]
      .filter((row) => row.ownerId === ownerId && row.trash === null)
      .filter((row) => row.visibility === 'restricted' && row.readerIds.length > 0)
      .flatMap(({ id, published, readerIds }) =>
        published === null
          ? []
          : [{ id, title: published.revision.title, at: published.at, readerIds }],
      )
      .toSorted((a, b) => b.at.getTime() - a.at.getTime() || (a.id > b.id ? -1 : 1))
      .slice(0, limit)
      .map(({ id, title, readerIds }) => ({ id, title, readers: this.peopleOf(readerIds) }));
  }

  async countOwn(userId: string): Promise<OwnNoteCounts> {
    const limit = Number.POSITIVE_INFINITY;
    const drafts = async (state: DraftState) =>
      (await this.listDrafts({ userId, state, limit })).drafts;
    const all = await drafts('all');
    return {
      all: all.length,
      unpublished: (await drafts('unpublished')).length,
      changed: (await drafts('changed')).length,
      public: (await drafts('public')).length,
      restricted: (await drafts('restricted')).length,
      private: (await drafts('private')).length,
      co_editing: (await drafts('co_editing')).length,
      tags: nameCounts(all.flatMap((draft) => draft.tags)),
    };
  }

  async setPinned(id: string, ownerId: string, pinned: boolean): Promise<boolean> {
    const row = this.lock(id);
    if (row === null || row.ownerId !== ownerId || row.trash !== null) return false;
    row.pinned = pinned;
    return true;
  }

  async setRelationHidden(
    id: string,
    ownerId: string,
    relationId: string,
    hidden: boolean,
  ): Promise<boolean> {
    const row = this.lock(id);
    if (row === null || row.ownerId !== ownerId || row.trash !== null) return false;
    const others = row.hiddenRelationIds.filter((other) => other !== relationId);
    row.hiddenRelationIds = hidden ? [...others, relationId] : others;
    return true;
  }

  async setStatus(
    id: string,
    ownerId: string,
    change: StatusChange,
    at: Date,
  ): Promise<OutdatedState | SuccessorError | null> {
    const row = this.lock(id);
    if (row === null || row.ownerId !== ownerId || row.trash !== null) return null;
    const current = { status: row.status, successorId: row.successorId };
    const revision =
      change.successorId == null
        ? null
        : (this.publishedNote(change.successorId, ownerId)?.revision ?? null);
    const error = checkSuccessor(
      id,
      current,
      change,
      revision,
      this.rows,
      (noteId) => this.publishedNote(noteId, ownerId) !== null,
    );
    if (error) return error;
    const next = changedStatus(current, change);
    if (next === current) return current;
    Object.assign(row, next);
    this.recordChange(id, 'status', at);
    this.events.push({ type: 'note.status_changed', noteId: id });
    return next;
  }

  async setAcceptsComments(
    id: string,
    ownerId: string,
    acceptsComments: boolean,
  ): Promise<boolean> {
    const row = this.lock(id);
    if (row === null || row.ownerId !== ownerId || row.trash !== null) return false;
    row.acceptsComments = acceptsComments;
    return true;
  }

  async findSuccessorStep(id: string, fromOwnerId: string, viewerId: string) {
    const row = this.lock(id);
    if (
      !row?.published ||
      !isListedFor(accessOf(row), fromOwnerId) ||
      !isListedFor(accessOf(row), viewerId)
    )
      return null;
    return {
      id: row.id,
      title: row.published.revision.title,
      status: row.status,
      ownerId: row.ownerId,
      successorId: row.successorId,
    };
  }

  async findSummaries(ids: string[], readableBy: string): Promise<NoteSummary[]> {
    return ids.flatMap((id) => {
      const row = this.lock(id);
      const note = row && this.listedSummary(row, readableBy);
      return note ? [note] : [];
    });
  }

  async findLinkPreviews(ids: string[], readableBy: string): Promise<LinkPreview[]> {
    return ids.flatMap((id) => {
      const row = this.lock(id);
      const note = row && this.listedSummary(row, readableBy);
      return row?.published && note ? [{ note, excerpt: row.published.excerpt }] : [];
    });
  }

  async findRevisionNumbers(revisionIds: string[]): Promise<Map<string, number>> {
    const wanted = new Set(revisionIds);
    return new Map(
      [...this.rows.values()].flatMap((row) =>
        row.revisions.filter((r) => wanted.has(r.id)).map((r) => [r.id, r.number] as const),
      ),
    );
  }

  async hasSharedNotes(ownerId: string): Promise<boolean> {
    return [...this.rows.values()].some(
      (row) => row.ownerId === ownerId && row.revisions.some((r) => r.shared !== null),
    );
  }

  async findPublishedBodies(ids: string[], readableBy: string): Promise<PublishedBody[]> {
    return ids.flatMap((id) => {
      const row = this.lock(id);
      const published = row?.published;
      return row && published && isListedFor(accessOf(row), readableBy)
        ? [
            {
              id,
              revision: published.revision.number,
              body: published.revision.body,
              headings: published.headings,
            },
          ]
        : [];
    });
  }

  async listPublicAfter(afterNumber: number, limit: number): Promise<PublicNote[]> {
    return [...this.rows.values()]
      .filter((row) => row.visibility === 'public' && row.trash === null)
      .flatMap((row) => {
        const note = this.summaryOf(row);
        return row.published && note && note.number > afterNumber
          ? [{ ...note, body: row.published.revision.body }]
          : [];
      })
      .toSorted((a, b) => a.number - b.number)
      .slice(0, limit);
  }

  async countTags({
    readableBy,
    author,
    publicOnly,
    keys,
  }: TagCountQuery): Promise<TagNameCount[]> {
    const listed = [...this.rows.values()]
      .flatMap((row) => this.listedSummary(row, readableBy) ?? [])
      .filter(
        (note) =>
          (author === undefined || note.owner.handle === author) &&
          (!publicOnly || note.visibility === 'public'),
      );
    return nameCounts(listed.flatMap((note) => note.tags)).filter(
      ({ key }) => keys === undefined || keys.includes(key),
    );
  }

  async latestPublicLink(fromOwnerId: string, toOwnerId: string) {
    const isPublicOf = (row: NoteRow | undefined, ownerId: string) =>
      row !== undefined &&
      row.ownerId === ownerId &&
      row.published !== null &&
      row.visibility === 'public' &&
      accessOf(row).deletedAt === null;
    const [latest] = [...this.rows.values()]
      .filter((row) => isPublicOf(row, fromOwnerId))
      .flatMap((row) =>
        (row.published?.links ?? [])
          .filter((link) => isPublicOf(this.rows.get(link.targetId), toOwnerId))
          .flatMap((link) => {
            const target = this.rows.get(link.targetId);
            const from = this.summaryOf(row);
            const to = target && this.summaryOf(target);
            return from && to ? [{ from, to }] : [];
          }),
      )
      .toSorted((a, b) => newestFirst(a.from, b.from) || (a.to.id < b.to.id ? 1 : -1));
    return latest === undefined
      ? null
      : {
          from: { id: latest.from.id, title: latest.from.title },
          to: { id: latest.to.id, title: latest.to.title },
        };
  }

  async listAuthors(q: Parameters<NoteRepository['listAuthors']>[0]): Promise<AuthorCount[]> {
    const counts = new Map<string, AuthorCount>();
    for (const row of this.rows.values()) {
      const owner = this.listedSummary(row, q.readableBy)?.owner;
      if (!owner || owner.disabled) continue;
      if (
        ![owner.displayName, owner.handle].some((name) =>
          q.exact ? foldName(name) === q.text : foldName(name).includes(q.text),
        )
      ) {
        continue;
      }
      const counted = counts.get(owner.id);
      counts.set(owner.id, { ...owner, count: (counted?.count ?? 0) + 1 });
    }
    return [...counts.values()]
      .toSorted(
        (a, b) => b.count - a.count || (a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0),
      )
      .slice(0, q.limit);
  }

  async resolveLinks(
    refs: NoteLinkRef[],
    readableBy: string | null,
    writers: string[] = [],
  ): Promise<NoteLink[]> {
    const linkable = [...this.rows.values()].flatMap((row) => {
      const note =
        readableBy === null
          ? isPublic(accessOf(row))
            ? this.summaryOf(row)
            : null
          : this.listedSummary(row, readableBy);
      const readableByWriters = writers.every((id) => isListedFor(accessOf(row), id));
      return row.published !== null && note !== null && readableByWriters ? [note] : [];
    });
    return refs.map((ref): NoteLink => {
      const matches = linkable.filter((n) =>
        ref.kind === 'title'
          ? n.title === ref.title
          : ref.kind === 'number'
            ? n.number === ref.number
            : n.id === ref.id,
      );
      if (ref.kind === 'title' && matches.length > 1) {
        return { ...ref, targetId: null, unresolved: 'ambiguous' };
      }
      return { ...ref, targetId: matches[0]?.id ?? null };
    });
  }

  async listBacklinks(targetId: string, readableBy: string): Promise<Backlink[]> {
    return [...this.rows.values()]
      .flatMap((row) => {
        const note = this.listedSummary(row, readableBy);
        const link = row.published?.links.find((l) => l.targetId === targetId);
        return note !== null && row.published && row.id !== targetId && link
          ? [{ note, revision: row.published.revision.number, context: link.context }]
          : [];
      })
      .toSorted((a, b) => newestFirst(a.note, b.note));
  }

  async listOutgoingLinks(sourceId: string, readableBy: string): Promise<LinkedNote[]> {
    const links = this.lock(sourceId)?.published?.links ?? [];
    return links
      .flatMap(({ targetId, context }) => {
        const target = targetId === sourceId ? null : this.publishedNote(targetId, readableBy);
        return target === null ? [] : [{ ...target, context }];
      })
      .toSorted((a, b) => newestFirst(a.note, b.note));
  }

  async listRelations(noteId: string, readableBy: string): Promise<PublishedRelation[]> {
    const row = this.lock(noteId);
    if (!row) return [];
    const outgoing = (row.published?.revision.relations ?? []).flatMap((relation) => {
      const target = this.publishedNote(relation.target.noteId, readableBy);
      return target === null
        ? []
        : [{ ...target, direction: 'outgoing' as const, relation, hidden: false }];
    });
    const incoming = [...this.rows.values()].flatMap(({ id, published }) => {
      const relations = published?.revision.relations.filter((r) => r.target.noteId === noteId);
      const source = relations?.length ? this.publishedNote(id, readableBy) : null;
      return source === null || !relations ? [] : [{ source, relations }];
    });
    return [
      ...outgoing,
      ...incoming
        .toSorted((a, b) => newestFirst(a.source.note, b.source.note))
        .flatMap(({ source, relations }) =>
          relations.map((relation) => ({
            ...source,
            direction: 'incoming' as const,
            relation,
            hidden: row.hiddenRelationIds.includes(relation.id),
          })),
        ),
    ];
  }

  async listMentions(noteId: string): Promise<NoteMention[]> {
    return (this.lock(noteId)?.published?.mentions ?? []).map((m) => ({ ...m }));
  }

  async findPublishedByTitles(titles: string[], readableBy: string): Promise<PublishedNote[]> {
    const wanted = new Set(titles);
    return [...this.rows.keys()].flatMap((id) => {
      const found = this.publishedNote(id, readableBy);
      return found !== null && wanted.has(found.note.title) ? [found] : [];
    });
  }

  async countBacklinks(targetIds: string[], readableBy: string): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const targetId of targetIds) {
      const count = (await this.listBacklinks(targetId, readableBy)).length;
      if (count > 0) counts.set(targetId, count);
    }
    return counts;
  }

  async listPublished(ownerId: string): Promise<(NoteSummary & { inherited: boolean })[]> {
    return [...this.rows.values()]
      .flatMap((row) => {
        const note = row.ownerId === ownerId ? this.listedSummary(row, ownerId) : null;
        return note?.published ? [{ ...note, inherited: row.originalOwnerId !== ownerId }] : [];
      })
      .toSorted(newestFirst);
  }

  async countHumanRevisionsByDay(authorId: string, since: Date): Promise<DayCount[]> {
    const counts = new Map<string, number>();
    for (const row of this.rows.values()) {
      for (const r of row.revisions) {
        if (r.authorId !== authorId || r.authorType !== 'human' || r.createdAt < since) continue;
        const day = tokyoDay(r.createdAt);
        counts.set(day, (counts.get(day) ?? 0) + 1);
      }
    }
    return [...counts].map(([day, count]) => ({ day, count }));
  }

  async listRevisions(noteId: string, scope: RevisionScope): Promise<RevisionSummary[]> {
    return this.revisionsIn(noteId, scope)
      .map(({ tags, emoji, aiGenerated, body, relations, ...summary }) => summary)
      .toReversed();
  }

  async findRevision(
    noteId: string,
    number: number,
    scope: RevisionScope,
    withHtml = false,
  ): Promise<Revision | null> {
    return this.revisionsIn(noteId, scope, withHtml).find((r) => r.number === number) ?? null;
  }

  async sharedPublishedRevisions(versions: ReadonlyMap<string, number>) {
    const visible = new Set<string>();
    for (const [id, number] of versions)
      if (await this.isPublishedRevision(id, number, 'shared')) visible.add(id);
    return visible;
  }

  async isPublishedRevision(
    noteId: string,
    number: number,
    scope: RevisionScope,
  ): Promise<boolean> {
    return (this.lock(noteId)?.revisions ?? []).some(
      (r) =>
        r.number === number && r.renderedHtml !== null && (scope === 'all' || r.shared !== null),
    );
  }

  async listTokenWrites(
    userId: string,
    tokenId: string,
    since: Date | null,
  ): Promise<TokenWrittenNote[]> {
    return [...this.rows.values()]
      .flatMap((row) => {
        const byToken = (r: RevisionRow) =>
          r.tokenId === tokenId && (since === null || r.createdAt >= since);
        const last = row.revisions.findLast(byToken);
        const latest = row.revisions.at(-1);
        const before = row.revisions.findLast((r) => !byToken(r));
        if (!isDraftShownTo(accessOf(row), userId) || !last || !latest) return [];
        const note: TokenWrittenNote = {
          id: row.id,
          number: row.number,
          title: row.title,
          updatedAt: row.updatedAt,
          createdByType: row.createdByType,
          editing: row.session !== null,
          latestRevision: latest.number,
          revisionBefore: before?.number ?? null,
          beforeMoved:
            before !== latest && row.revisions.every((r) => r.number !== (before?.number ?? 0) + 1),
          restoredSince: row.revisions.some(
            (r) => !byToken(r) && r.trigger === 'restore' && r.number > last.number,
          ),
          draftAsBefore: sameContent(row, before ?? EMPTY_CONTENT),
          publishedRevision: row.published?.revision.number ?? null,
          publishedAsBefore:
            row.published !== null && sameContent(row.published.revision, before ?? EMPTY_CONTENT),
        };
        return [{ note, writtenAt: last.createdAt }];
      })
      .toSorted(
        (a, b) => b.writtenAt.getTime() - a.writtenAt.getTime() || (a.note.id < b.note.id ? 1 : -1),
      )
      .map(({ note }) => note);
  }

  /** scope の範囲の版を古い順に。shared ならほかの人に見せた版だけを、1 つ前に見せた版と比べた文字数にする */
  private revisionsIn(noteId: string, scope: RevisionScope, withHtml = false): Revision[] {
    return (this.lock(noteId)?.revisions ?? []).flatMap(
      ({ id, authorId, tokenId, shared, renderedHtml, ...rest }) => {
        const author = this.users.owner(authorId);
        if (!author) return [];
        const revision = { ...rest, author, ...(withHtml ? { renderedHtml } : {}) };
        if (scope === 'all') return [revision];
        return shared === null
          ? []
          : [{ ...revision, charsAdded: shared.added, charsRemoved: shared.removed }];
      },
    );
  }

  async usedAttachmentIds(ids: string[]): Promise<string[]> {
    // 公開中の版も版の 1 つ
    const bodies = [...this.rows.values()].flatMap((r) => [
      r.body,
      ...r.revisions.map((v) => v.body),
    ]);
    const used = new Set(bodies.flatMap(attachmentIdsIn));
    return ids.filter((id) => used.has(id));
  }

  async isAttachmentListedFor(
    { id: attachmentId, uploaderId }: Pick<Attachment, 'id' | 'uploaderId'>,
    readableBy: string,
  ): Promise<boolean> {
    // 下書きと公開中の版の本文から、その都度読み取る（PostgreSQL の実装は書くたびに note_attachments へ記録する）
    return [...this.rows.values()].some((row) => {
      const { ownerId, attachmentWriters: writers } = row;
      if (!writtenIn({ ownerId, writers })({ attachmentId, writerId: uploaderId })) return false;
      const bodies = { draft: row.body, published: row.published?.revision.body ?? '' };
      return (['draft', 'published'] as const).some(
        (body) =>
          isBodyShownTo(accessOf(row), body, readableBy) &&
          attachmentIdsIn(bodies[body]).includes(attachmentId),
      );
    });
  }

  async listAttachmentWriters(noteId: string): Promise<AttachmentWriter[]> {
    return [...(this.lock(noteId)?.attachmentWriters ?? [])];
  }

  async listWriters(noteId: string): Promise<string[]> {
    const row = this.lock(noteId);
    if (!row) return [];
    return [...new Set([...row.revisions.map((r) => r.authorId), ...row.inheritedWriterIds])];
  }

  /** readableBy の人に並べるノート（isListedFor）なら、その見出し。並べないか持ち主がいなければ null */
  private listedSummary(row: NoteRow, readableBy: string): NoteSummary | null {
    return isListedFor(accessOf(row), readableBy) ? this.summaryOf(row) : null;
  }

  /** readableBy の人に並べる、公開したノートの見出しと公開中の版の番号。ほかは null */
  publishedNote(id: string, readableBy: string): PublishedNote | null {
    const row = this.lock(id);
    const note = row && this.listedSummary(row, readableBy);
    return row?.published && note ? { note, revision: row.published.revision.number } : null;
  }

  /**
   * 公開したノートは公開中の版の内容を、まだ公開していないノートは下書きの題と AI 生成の印を見せる。持ち主がいなければ null
   */
  private summaryOf(row: NoteRow): NoteSummary | null {
    const owner = this.users.owner(row.ownerId);
    if (!owner) return null;
    const { published } = row;
    return {
      id: row.id,
      number: row.number,
      owner,
      published: published !== null,
      title: published?.revision.title ?? row.title,
      tags: [...(published?.revision.tags ?? [])],
      emoji: published?.revision.emoji ?? null,
      aiGenerated: published?.revision.aiGenerated ?? row.aiGenerated,
      revision: published?.revision.number ?? null,
      visibility: row.visibility,
      status: row.status,
      createdByType: row.createdByType,
      lastEditedByType: published?.revision.authorType ?? row.lastEditedByType,
      createdAt: row.createdAt,
      updatedAt: published?.at ?? row.updatedAt,
    };
  }

  async update(
    id: string,
    decide: (current: NoteForUpdate | null) => NoteUpdateDecision,
  ): Promise<Decided<NoteUpdateDecision>> {
    const row = this.lock(id);
    const decision = decide(row && this.forUpdate(row));
    if (decision.kind !== 'write' || row === null)
      return { decision, draft: await this.findDraft(id) };

    const u = decision.update;
    if (!closeAppliedRow(this.users.suggestions, id, u, this.events))
      return { decision: { kind: 'conflict' }, draft: await this.findDraft(id) };
    const { history } = u;
    const written = {
      title: u.title,
      tags: [...u.tags],
      relations: structuredClone(u.relations),
      emoji: u.emoji,
      aiGenerated: u.aiGenerated,
      body: u.body,
    };
    for (const file of attachmentIdsIn(u.body)) this.users.storageCleanups.unusedSince.delete(file);
    this.rows.set(id, {
      ...row,
      ...written,
      // 自動保存は人、独立した版を作る書き込みはその版を書いた人
      lastEditedByType: history.kind === 'standalone' ? history.revision.authorType : 'human',
      version: u.version,
      ...(history.kind === 'standalone'
        ? {
            session: null,
            revisions: [
              ...row.revisions,
              // 割り込まれた人の版には書く前の内容を、書き込みの版には書いた内容を写す
              ...(history.interrupted ? [revisionRow(history.interrupted, row, u.at)] : []),
              revisionRow(history.revision, written, u.at),
            ],
          }
        : {
            sessionGeneration:
              row.session === null ? row.sessionGeneration + 1 : row.sessionGeneration,
            session: { ...history.session, lastEditedAt: u.at },
          }),
      attachmentWriters: [
        ...row.attachmentWriters,
        ...(u.filesWrittenBy === null
          ? []
          : newAttachmentWriters(row.body, u.body, u.filesWrittenBy)
        ).filter(
          (added) =>
            !row.attachmentWriters.some(
              (w) => w.attachmentId === added.attachmentId && w.writerId === added.writerId,
            ),
        ),
      ],
      updatedAt: u.at,
    });
    this.events.push(...u.events);
    return { decision, draft: await this.findDraft(id) };
  }

  async listOpenSessions(): Promise<OpenSessionEntry[]> {
    return [...this.rows.values()].flatMap((row) =>
      row.session === null ? [] : [{ noteId: row.id, session: row.session }],
    );
  }

  async closeSession(
    id: string,
    decide: (current: NoteForUpdate | null) => SessionClosing | null,
  ): Promise<Decided<SessionClosing | null>> {
    const row = this.lock(id);
    const closing = decide(row && this.forUpdate(row));
    if (closing === null || row === null)
      return { decision: closing, draft: await this.findDraft(id) };

    // 本文は変えないので、バージョン番号・更新日時・最後に書いた人・タグ・公開中の版はそのまま
    this.rows.set(id, {
      ...row,
      sessionGeneration: closing.next ? row.sessionGeneration + 1 : row.sessionGeneration,
      session: closing.next && { ...closing.next, lastEditedAt: null },
      revisions: closing.revision
        ? [...row.revisions, revisionRow(closing.revision, row, closing.at)]
        : row.revisions,
    });
    this.events.push(...closing.events);
    return { decision: closing, draft: await this.findDraft(id) };
  }

  async publish(
    id: string,
    decide: (
      current: NoteForUpdate | null,
      outdated: { successorId: string | null } | null,
    ) => NotePublishDecision,
  ): Promise<Decided<NotePublishDecision>> {
    const row = this.lock(id);
    const visible =
      row?.successorId && this.publishedNote(row.successorId, row.ownerId) ? row.successorId : null;
    const decision = decide(
      row && this.forUpdate(row),
      row?.status === 'outdated' ? { successorId: visible } : null,
    );
    if (decision.kind !== 'publish' || row === null)
      return { decision, draft: await this.findDraft(id) };

    const p = decision.publication;
    const created = p.revision
      ? [...row.revisions, revisionRow(p.revision, row, p.at)]
      : row.revisions;
    const latest = created.at(-1);
    if (latest === undefined) throw new Error(`ノート ${id} には公開する版がありません`);
    // 公開する版は最新の版。ほかの人に見せるなら、見せた版にする
    const revision = {
      ...latest,
      renderedHtml: p.renderedHtml,
      ...(p.share === null ? {} : { shared: { ...p.share } }),
    };
    // 本文は変えないので、バージョン番号・更新日時はそのまま
    this.rows.set(id, {
      ...row,
      ...p.access,
      ...(p.clearOutdated && NOT_OUTDATED),
      session: null,
      revisions: [...created.slice(0, -1), revision],
      published: {
        revision,
        renderedHtml: p.renderedHtml,
        headings: [...p.headings],
        excerpt: p.excerpt,
        at: p.at,
        firstAt: row.published?.firstAt ?? p.at,
        links: p.links.map((l) => ({ ...l })),
        mentions: p.mentions.map((m) => ({ ...m })),
      },
      lastFeedAt: p.lastFeedAt,
    });
    if (p.access !== null) this.recordChange(id, 'visibility', p.at);
    this.recordChange(id, 'publish', p.at);
    this.events.push(...p.events);
    return { decision, draft: await this.findDraft(id) };
  }

  async changeAccess(
    id: string,
    decide: (current: NoteForUpdate | null) => NoteAccessDecision,
  ): Promise<Decided<NoteAccessDecision>> {
    const row = this.lock(id);
    const decision = decide(row && this.forUpdate(row));
    if (decision.kind !== 'write' || row === null)
      return { decision, draft: await this.findDraft(id) };

    const { expectedCommentVersion } = decision.change;
    if (
      expectedCommentVersion !== undefined &&
      memoryCommentVersion(this.users.comments, id) !== expectedCommentVersion
    ) {
      return {
        decision: { kind: 'target_changed', commentsChanged: true },
        draft: await this.findDraft(id),
      };
    }

    // 本文は変えないので、バージョン番号・更新日時・セッション・公開中の版はそのまま
    const { visibility, readerIds, coEditorIds, at, trash, share, lastFeedAt, restoreDailyDate } =
      decision.change;
    if (
      restoreDailyDate &&
      [...this.rows.values()].some(
        (other) => other.ownerId === row.ownerId && other.dailyDate === restoreDailyDate,
      )
    ) {
      return { decision: { kind: 'target_changed' }, draft: null };
    }
    this.rows.set(id, {
      ...row,
      lastFeedAt: lastFeedAt ?? row.lastFeedAt,
      audienceWidenedAt: widensAudience(this.forUpdate(row), decision.change)
        ? at
        : row.audienceWidenedAt,
      visibility,
      readerIds: [...readerIds],
      coEditorIds: [...coEditorIds],
      trashGeneration: row.trashGeneration + (trash ? 1 : 0),
      trash: trash && { ...trash },
      dailyDate: trash ? null : (restoreDailyDate ?? row.dailyDate),
      trashedDailyDate: trash ? (row.dailyDate ?? undefined) : undefined,
      ...(share === null ? {} : this.sharePublished(row, share)),
    });
    this.recordChange(id, trash === null ? 'visibility' : 'delete', at);
    this.events.push(...decision.change.events);
    return { decision, draft: await this.findDraft(id) };
  }

  private transferTargets(fromId: string) {
    const shared = [...this.rows.values()].filter(
      (row) =>
        row.ownerId === fromId &&
        row.trash === null &&
        row.published !== null &&
        row.visibility !== 'private',
    );
    const books = [...this.users.bookRows.values()].filter(
      (book) => book.ownerId === fromId && book.visibility === 'public',
    );
    return { shared, books };
  }

  async transferPreview(fromId: string, viewerId: string) {
    const { shared, books } = this.transferTargets(fromId);
    const notes = shared
      .map((row) => ({
        number: row.number,
        title: this.publishedNote(row.id, viewerId)?.note.title ?? null,
        changed: this.draftOf(row).hasUnpublishedChanges,
      }))
      .sort((a, b) => a.number - b.number);
    return {
      count: notes.length,
      changed: notes.filter((row) => row.changed).length,
      books: books.length,
      notes,
      publicBooks: books
        .map(({ id, title }) => ({ id, title }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    };
  }

  async transferNotes({
    confirmed,
    fromId,
    toId,
    audit,
    detail,
  }: NoteTransfer): Promise<number | NoteTransferRefusal> {
    const { actorId, at } = audit;
    if (actorId !== null && !isActiveAdmin(await this.users.findById(actorId))) {
      return 'actor_not_admin';
    }
    if (!(await this.users.findById(fromId))?.disabled) return 'owner_not_disabled';
    const to = await this.users.findById(toId);
    if (to === null || !isActive(to)) return 'recipient_not_active';

    const targets = this.transferTargets(fromId);
    const shared = selectedNotes(targets.shared, confirmed?.expected);
    if (!shared) return 'transfer_changed';
    if (confirmed) {
      const { expected, to: handle } = confirmed;
      const books = selectedBooks(targets.books, expected);
      if (
        !books ||
        expected.count !== shared.length ||
        expected.changed !==
          shared.filter((row) => this.draftOf(row).hasUnpublishedChanges).length ||
        expected.books !== books.length
      )
        return 'transfer_changed';
      if (books.length) {
        const moving = new Set(shared.map((row) => row.id));
        const readable = (id: string) => moving.has(id) || this.publishedNote(id, toId) !== null;
        if (!books.every((book) => canTransferOutline(book.outline, readable)))
          return 'book_access_denied';
        for (const book of books) {
          book.ownerId = toId;
          book.idempotency = null;
          book.version++;
        }
        this.users.audits.push({
          id: uuidV7Ids.newId(),
          ...audit,
          detail: JSON.stringify({ to: handle, count: 0, bookIds: books.map((book) => book.id) }),
        });
      }
    }
    for (const handed of shared) {
      const row = this.leaveUnpublished(handed, toId, at);
      this.rows.set(row.id, {
        ...row,
        ownerId: toId,
        dailyDate: null,
        trashedDailyDate: undefined,
        readerIds: row.readerIds.filter((id) => id !== toId),
        coEditorIds: row.coEditorIds.filter((id) => id !== toId),
        pinned: false,
        idempotency: null,
      });
      this.recordChange(row.id, 'visibility', at);
      this.events.push({ type: 'note.owner_changed', noteId: row.id });
    }
    if (shared.length > 0) {
      this.users.audits.push({
        id: uuidV7Ids.newId(),
        ...audit,
        detail: detail(shared.map(({ id }) => id)),
      });
    }
    return shared.length;
  }

  /** PostgreSQL の実装の leaveUnpublished と同じ。まだ見せていないものを前の持ち主の未公開のノートに移し、残りを返す */
  private leaveUnpublished(row: NoteRow, toId: string, at: Date): NoteRow {
    const { published, revisions } = row;
    if (published === null || row.coEditorIds.includes(toId)) return row;
    const isSeen = (r: RevisionRow) => r.id === published.revision.id || r.shared !== null;
    const unseen = revisions.filter((r) => !isSeen(r));
    const changed = !sameContent(row, published.revision);
    if (!changed) this.dropUnseen(row);
    const last = unseen.at(-1);
    if (!changed && last === undefined) return row;

    const id = uuidV7Ids.newId();
    const inheritedWriterIds = [...row.inheritedWriterIds, ...revisions.map((r) => r.authorId)];
    this.lastNumber += 1;
    this.rows.set(id, {
      ...row,
      ...(!changed && last && draftOf(last)),
      id,
      number: this.lastNumber,
      originalOwnerId: row.ownerId,
      dailyDate: null,
      trashedDailyDate: undefined,
      visibility: changed ? row.visibility : 'private',
      readerIds: changed ? [...row.readerIds] : [],
      coEditorIds: changed ? [...row.coEditorIds] : [],
      session: changed ? row.session : null,
      revisions: unseen,
      attachmentWriters: [...row.attachmentWriters],
      inheritedWriterIds,
      published: null,
      lastFeedAt: null,
      audienceWidenedAt: null,
      pinned: false,
      hiddenRelationIds: [],
      ...NOT_OUTDATED,
      trashGeneration: 0,
      idempotency: null,
    });
    if (changed) {
      for (const suggestion of this.users.suggestions) {
        if (suggestion.noteId === row.id && suggestion.sender.kind !== 'reader') {
          suggestion.noteId = id;
        }
      }
      for (const { review } of this.users.reviews) {
        if (review.noteId === row.id) review.noteId = id;
      }
    }
    return {
      ...row,
      ...(changed && {
        ...draftOf(published.revision),
        version: row.version + 1,
        updatedAt: at,
      }),
      session: null,
      revisions: revisions.filter(isSeen),
      inheritedWriterIds,
    };
  }

  /** PostgreSQL の実装の dropUnseenSuggestions と dropUnseenReviews と同じ */
  private dropUnseen({ id, ownerId, body }: NoteRow): void {
    const { suggestions, reviews, tokens } = this.users;
    const ownTokens = new Set(
      [...tokens.values()].filter((t) => t.userId === ownerId).map((t) => t.id),
    );
    const keptSuggestions = suggestions.filter(
      ({ noteId, sender, status, content }) =>
        noteId !== id ||
        sender.kind === 'reader' ||
        (status === 'open' &&
          !(sender.kind === 'token' ? ownTokens.has(sender.tokenId) : sender.userId === ownerId) &&
          (content.kind === 'relation' || body.includes(content.original ?? ''))),
    );
    suggestions.splice(0, Infinity, ...keptSuggestions);
    const keptReviews = reviews.filter(
      (r) => r.review.noteId !== id || r.body === null || r.body === body,
    );
    reviews.splice(0, Infinity, ...keptReviews);
  }

  async listTrash(ownerId: string): Promise<TrashedNote[]> {
    return [...this.rows.values()]
      .flatMap((row) =>
        row.ownerId === ownerId && row.trash !== null
          ? [
              {
                id: row.id,
                number: row.number,
                title: row.title,
                visibility: row.visibility,
                readers: this.peopleOf(row.readerIds),
                coEditors: this.peopleOf(row.coEditorIds),
                publishedRevision: row.published?.revision.number ?? null,
                trashGeneration: row.trashGeneration,
                ...row.trash,
                ...(row.trashedDailyDate && { dailyDate: row.trashedDailyDate }),
              },
            ]
          : [],
      )
      .toSorted(
        (a, b) =>
          b.deletedAt.getTime() - a.deletedAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      );
  }

  async draftBodyStarts(
    userId: string,
    ids: readonly string[],
    length: number,
  ): Promise<Map<string, string>> {
    return new Map(
      ids.flatMap((id) => {
        const row = this.rows.get(id);
        return row && (row.ownerId === userId || isDraftShownTo(accessOf(row), userId))
          ? [[id, Array.from(row.body).slice(0, length).join('')] as const]
          : [];
      }),
    );
  }

  async purgeTrashed(now: Date, eventsFor: (noteId: string) => DomainEvent[]): Promise<number> {
    return this.purge((row) => row.trash !== null && row.trash.purgeAfter <= now, eventsFor);
  }

  async purgeTrashedNote(
    id: string,
    ownerId: string,
    eventsFor: (noteId: string) => DomainEvent[],
    trashGeneration: number,
  ): Promise<boolean | 'conflict'> {
    const target = this.rows.get(id);
    if (target?.ownerId === ownerId && target.trash && target.trashGeneration !== trashGeneration)
      return 'conflict';
    const mine = (row: NoteRow) => row.id === id && row.ownerId === ownerId && row.trash !== null;
    return this.purge(mine, eventsFor) > 0;
  }

  /** which に当たるノートを完全に消し、消した数を返す */
  private purge(which: (row: NoteRow) => boolean, eventsFor: (noteId: string) => DomainEvent[]) {
    const purged = new Set([...this.rows.values()].filter(which).map((row) => row.id));
    for (const id of purged) {
      this.rows.delete(id);
      this.events.push(...eventsFor(id));
    }
    // ほかのノートから消したノートへのリンクは、バックリンクに数えないので外す（リンク元の HTML のリンクはそのまま）
    for (const row of this.rows.values()) {
      const { published } = row;
      if (!published?.links.some((l) => purged.has(l.targetId))) continue;
      const links = published.links.filter((l) => !purged.has(l.targetId));
      this.rows.set(row.id, { ...row, published: { ...published, links } });
    }
    return purged.size;
  }

  async listChanges(afterSeq: number | null, limit: number): Promise<NoteChange[]> {
    return this.changes
      .filter((change) => afterSeq === null || change.seq > afterSeq)
      .slice(0, limit)
      .map((change) => ({ ...change }));
  }

  async latestChangeSeqs(ids: string[]): Promise<Map<string, number>> {
    // 書いた順に並ぶので、同じノートでは後ろの行の seq が残る
    return new Map(
      this.changes.filter((c) => ids.includes(c.noteId)).map((c) => [c.noteId, c.seq]),
    );
  }

  async latestChangeSeq(): Promise<number> {
    return this.changes.at(-1)?.seq ?? 0;
  }

  /** 外部連携向けの変更履歴に 1 行足す。完全に消しても残す */
  private recordChange(noteId: string, kind: NoteChange['kind'], at: Date) {
    this.changes.push({ seq: this.changes.length + 1, noteId, kind, at });
  }

  /** 公開中の版をほかの人に見せた版にした、版と公開中の版 */
  private sharePublished(row: NoteRow, share: DiffStats): Pick<NoteRow, 'revisions' | 'published'> {
    const { published } = row;
    if (published === null) throw new Error(`ノート ${row.id} には公開中の版がありません`);
    const revision = { ...published.revision, shared: { ...share } };
    return {
      revisions: row.revisions.map((r) => (r.id === revision.id ? revision : r)),
      published: { ...published, revision },
    };
  }

  /** 修正提案（MemorySuggestionRepository）が、書くと決める間に読むノート。なければ null */
  forSuggestion(id: string): NoteForSuggestion | null {
    const row = this.lock(id);
    if (row === null) return null;
    const { publishedRevision, ...note } = this.forUpdate(row);
    return {
      ...note,
      publishedRevision: publishedRevision?.number ?? null,
      acceptsComments: row.acceptsComments,
    };
  }

  /** PostgreSQL の実装の「行をロックして読み直す」にあたる。ID の形が正しくなければ null */
  private lock(id: string): NoteRow | null {
    return isUuid(id) ? (this.rows.get(id) ?? null) : null;
  }
}

const revisionRow = (
  revision: NewRevision,
  draft: Pick<NoteDraft, 'title' | 'tags' | 'emoji' | 'aiGenerated' | 'body' | 'relations'>,
  at: Date,
): RevisionRow => ({
  id: revision.id,
  number: revision.number,
  title: draft.title,
  tags: [...draft.tags],
  emoji: draft.emoji,
  aiGenerated: draft.aiGenerated,
  body: draft.body,
  relations: structuredClone(draft.relations),
  authorId: revision.authorId,
  tokenId: revision.tokenId,
  authorType: revision.authorType,
  trigger: revision.trigger,
  agentRevision: revision.agentRevision,
  charsAdded: revision.charsAdded,
  charsRemoved: revision.charsRemoved,
  startedAt: revision.startedAt,
  endedAt: revision.endedAt,
  shared: null,
  renderedHtml: null,
  createdAt: at,
});

const tagKeysOf = ({ tags }: { tags: string[] }): TagKey[] => tags.map(tagKey);

/** タグの表記ごとの数 */
function nameCounts(names: string[]): TagNameCount[] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ ...tagOf(name), count }));
}

/** 一覧に並べるかの判定に使う情報 */
const accessOf = (row: NoteRow) => ({
  ownerId: row.ownerId,
  visibility: row.visibility,
  readerIds: row.readerIds,
  coEditorIds: row.coEditorIds,
  deletedAt: row.trash?.deletedAt ?? null,
  published: row.published !== null,
});

/** 一覧の並び（更新日時の新しい順、同じなら ID の大きい順）で、a が b より前なら負、後ろなら正 */
const newestFirst = (a: NoteCursor, b: NoteCursor): number =>
  b.updatedAt.getTime() - a.updatedAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

const forUpdate = (row: NoteRow): Omit<NoteForUpdate, 'readers' | 'coEditors'> => {
  const latest = row.revisions.at(-1);
  const published = row.published?.revision;
  const shared = row.revisions.findLast((r) => r.shared !== null);
  return {
    ownerId: row.ownerId,
    visibility: row.visibility,
    deletedAt: row.trash?.deletedAt ?? null,
    trashGeneration: row.trashGeneration,
    dailyDate: row.trashedDailyDate ?? row.dailyDate ?? undefined,
    version: row.version,
    title: row.title,
    tags: [...row.tags],
    emoji: row.emoji,
    aiGenerated: row.aiGenerated,
    body: row.body,
    relations: structuredClone(row.relations),
    sessionGeneration: row.sessionGeneration,
    session: row.session,
    latestRevision: latest
      ? {
          id: latest.id,
          number: latest.number,
          body: latest.body,
          authorType: latest.authorType,
          agentRevision: latest.agentRevision,
        }
      : null,
    publishedRevision: published
      ? {
          id: published.id,
          number: published.number,
          title: published.title,
          tags: [...published.tags],
          emoji: published.emoji,
          aiGenerated: published.aiGenerated,
          body: published.body,
          relations: structuredClone(published.relations),
          authorType: published.authorType,
        }
      : null,
    sharedRevision: shared ? { number: shared.number, body: shared.body } : null,
    lastFeedAt: row.lastFeedAt,
  };
};
