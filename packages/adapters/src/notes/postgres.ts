import {
  type Attachment,
  type AttachmentWriter,
  type AuthorCount,
  attachmentIdsIn,
  type Backlink,
  changedStatus,
  checkSuccessor,
  type DayCount,
  type Decided,
  type DiffStats,
  type DomainEvent,
  type DraftHead,
  type DraftListPage,
  type DraftListQuery,
  type DraftState,
  type LinkedNote,
  type LinkPreview,
  type Muted,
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
  type NoteIdsQuery,
  type NoteLink,
  type NoteLinkRef,
  type NoteListFilter,
  type NoteListPage,
  type NoteListQuery,
  type NoteMention,
  type NoteOwner,
  type NotePublishDecision,
  type NoteRef,
  type NoteRelation,
  type NoteRepository,
  type NoteSummary,
  type NoteTransfer,
  type NoteTransferRefusal,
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
  selectedNotes,
  type TagCountQuery,
  type TagKey,
  type TagNameCount,
  type TaskNote,
  type TaskNoteQuery,
  type TokenWrittenNote,
  type TrashedNote,
  tagKey,
  tagKeyText,
  tagOf,
  widensAudience,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  ne,
  not,
  notInArray,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from 'drizzle-orm';
import { alias, union } from 'drizzle-orm/pg-core';
import { keepAttachments } from '../attachments/postgres.js';
import { transferPublicBooks } from '../books/postgres.js';
import { lockCommentVersion } from '../comments/postgres.js';
import { dayIn } from '../day-sql.js';
import { isUuid, uuidV7Ids } from '../ids/uuidv7.js';
import { outboxRow } from '../outbox/postgres.js';
import { movePeerReviews } from '../peer-reviews/move.js';
import { dropUnseenReviews, moveReviews } from '../reviews/move.js';
import { containsTerm } from '../search/contains-term.js';
import { closeApplied } from '../suggestions/apply.js';
import { dropDraftSuggestions, moveDraftSuggestions } from '../suggestions/move.js';
import { auditRow } from '../users/audit-row.js';
import { type OwnerRow, ownerColumns, toOwner } from '../users/owner.js';
import { authorNameMatches, isActiveAdmin } from '../users/postgres.js';
import { draftCursor } from './draft-cursor.js';
import { includesUser, listedFor, listedForUsing } from './listed-for.js';

const {
  auditLogs,
  books,
  notes,
  noteRevisions,
  tags,
  noteTags,
  noteLinks,
  noteRelations,
  noteMentions,
  noteCoEditors,
  noteReaders,
  noteChanges,
  noteAttachments,
  noteAttachmentWriters,
  revisionAttachments,
  outboxEvents,
  users,
} = schema;

/** 公開中の版。最新の版（noteRevisions）と同じ表を、別の名前で結合する */
const publishedRevisions = alias(noteRevisions, 'published_revisions');

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** 下書きを読む。トランザクションの中で読めば、そのトランザクションで書いたものが見える */
async function readDraft(db: Db | Tx, id: string): Promise<NoteDraft | null> {
  const [row] = await db
    .select(draftColumns)
    .from(notes)
    .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
    .where(eq(notes.id, id));
  return row ? toDraft(row) : null;
}

/** 下書きの内容。版にはこれをそのまま写す */
interface DraftContent {
  title: string;
  tags: string[];
  emoji: string | null;
  aiGenerated: boolean;
  body: string;
  relations: NoteRelation[];
}

/** 版の行。版にはその時点の下書きの全文を写す。HTML は公開するときに作る */
const revisionRow = (noteId: string, revision: NewRevision, content: DraftContent, at: Date) => ({
  ...revision,
  noteId,
  title: content.title,
  tags: content.tags,
  emoji: content.emoji,
  aiGenerated: content.aiGenerated,
  body: content.body,
  relations: content.relations,
  createdAt: at,
});

const keyTextOf = (name: string): string => tagKeyText(tagKey(name));

/** 下書きのタグの列。表記と、絞り込みに使う鍵をいつも一緒に書く */
const draftTags = (names: string[]) => ({ tags: names, tagKeys: names.map(keyTextOf) });

/**
 * ノートにタグを付ける。タグは鍵で一意で、まだなければ足し、付けた人の表記はノートとの組に持つ。同じ新しいタグを足す公開どうしは、
 * 先に足したほうの終わりを待つので、鍵の順に足して、互いに待ち合わないようにする
 */
async function addTags(tx: Tx, noteId: string, names: string[]) {
  if (names.length === 0) return;
  const nameOf = new Map(names.map((name) => [keyTextOf(name), name]));
  const keys = [...nameOf.keys()].toSorted();
  await tx
    .insert(tags)
    .values(keys.map((key) => ({ id: uuidV7Ids.newId(), key })))
    .onConflictDoNothing({ target: tags.key });
  const rows = await tx.select().from(tags).where(inArray(tags.key, keys));
  await tx
    .insert(noteTags)
    .values(rows.map(({ id, key }) => ({ noteId, tagId: id, name: nameOf.get(key) ?? key })));
}

/** 版の番号・本文・書いた人の種類を読む。id が null なら null */
async function revisionOf(tx: Tx, id: string | null) {
  if (id === null) return null;
  const [row] = await tx
    .select({
      id: noteRevisions.id,
      number: noteRevisions.number,
      title: noteRevisions.title,
      tags: noteRevisions.tags,
      emoji: noteRevisions.emoji,
      aiGenerated: noteRevisions.aiGenerated,
      body: noteRevisions.body,
      relations: noteRevisions.relations,
      authorType: noteRevisions.authorType,
      agentRevision: noteRevisions.agentRevision,
    })
    .from(noteRevisions)
    .where(eq(noteRevisions.id, id));
  return row ?? null;
}

/** ほかの人に最後に見せた版（見せた版のうち番号のいちばん大きいもの）の番号と本文。まだ見せていなければ null */
async function sharedRevisionOf(tx: Tx, noteId: string) {
  const [row] = await tx
    .select({ number: noteRevisions.number, body: noteRevisions.body })
    .from(noteRevisions)
    .where(and(eq(noteRevisions.noteId, noteId), isNotNull(noteRevisions.sharedCharsAdded)))
    .orderBy(desc(noteRevisions.number))
    .limit(1);
  return row ?? null;
}

/** 持ち主が指定した人（読める人か共同編集者）を、userIds に置き換える */
async function replacePeople(
  tx: Tx,
  table: typeof noteReaders | typeof noteCoEditors,
  noteId: string,
  userIds: string[],
) {
  await tx.delete(table).where(eq(table.noteId, noteId));
  if (userIds.length === 0) return;
  await tx.insert(table).values(userIds.map((userId) => ({ noteId, userId })));
}

/** セッションが開いていないノートの、セッションの列 */
const closedSession = { sessionEditorId: null, sessionStartedAt: null, lastEditedAt: null };

/**
 * ノートの行のセッションの列から、編集中のセッションを組み立てる。開いていなければ null。
 * 人が空なら、人の列がない前の版が開いたセッションで、書けたのは持ち主だけなので持ち主のものにする。前の版は閉じるときに人を消さないので、
 * 前の版に戻して書いたあとは、前に編集していた人が残っていることがある。書けるのが持ち主だけの間は、残るのも持ち主なので違いは出ない
 */
const openSession = ({
  ownerId,
  sessionEditorId,
  sessionStartedAt: startedAt,
  lastEditedAt,
}: Pick<
  typeof notes.$inferSelect,
  'ownerId' | 'sessionEditorId' | 'sessionStartedAt' | 'lastEditedAt'
>): OpenSession | null =>
  startedAt === null ? null : { editorId: sessionEditorId ?? ownerId, startedAt, lastEditedAt };

async function visibleSuccessor(tx: Tx, id: string, ownerId: string) {
  const [visible] = await tx
    .select({ id: notes.id, successorId: notes.successorId })
    .from(notes)
    .where(and(eq(notes.id, id), isNotNull(notes.publishedRevisionId), listedFor(ownerId)));
  return visible;
}

/** ノートの読める人と共同編集者。指定できるのは、非公開でないノートだけ */
async function peopleOfNote(tx: Tx, id: string, { visibility }: Pick<Note, 'visibility'>) {
  const [people] =
    visibility === 'private'
      ? []
      : await tx
          .select({ readers: peopleOf(noteReaders), coEditors: peopleOf(noteCoEditors) })
          .from(notes)
          .innerJoin(users, eq(users.id, notes.ownerId))
          .where(eq(notes.id, id));
  return people ?? { readers: [], coEditors: [] };
}

/** lockNote と同じ強さでロックし、修正提案を足すか閉じるかを決めるのに要るものだけを読む（本文や版を、ロックしている間に読まない） */
export async function lockNoteForSuggestion(tx: Tx, id: string): Promise<NoteForSuggestion | null> {
  const [row] = await tx
    .select({
      ownerId: notes.ownerId,
      visibility: notes.visibility,
      deletedAt: notes.deletedAt,
      version: notes.version,
      publishedRevisionId: notes.publishedRevisionId,
      acceptsComments: notes.acceptsComments,
    })
    .from(notes)
    .where(eq(notes.id, id))
    .for('no key update');
  if (!row) return null;
  const { publishedRevisionId, ...note } = row;
  const [published] =
    publishedRevisionId === null
      ? []
      : await tx
          .select({ number: noteRevisions.number })
          .from(noteRevisions)
          .where(eq(noteRevisions.id, publishedRevisionId));
  return {
    ...note,
    ...(await peopleOfNote(tx, id, note)),
    publishedRevision: published?.number ?? null,
  };
}

/**
 * ノートの行を FOR NO KEY UPDATE でロックして読み直す。ノートがなければ null。ID は書き換えないので、同じノートの書き込みと
 * 完全削除（purge の FOR UPDATE）だけを待たせ、このノートへのリンクを書くほかの公開（replaceLinks の FOR KEY SHARE）は待たせない。
 * FOR UPDATE にすると、互いにリンクしたノートの公開が待ち合う。
 * 版を写すための下書きの内容と、公開中の版の ID（まだ公開していなければ null）も返す
 */
async function lockNote(
  tx: Tx,
  id: string,
): Promise<{
  current: NoteForUpdate;
  outdated: { successorId: string | null } | null;
  draft: DraftContent;
  publishedRevisionId: string | null;
} | null> {
  // 行をロックしてから、別の文で版を読む。版を結合して 1 つの文で読むと、ロックを待ったときに
  // ノートの行だけが読み直され、結合した版は待つ前のまま残る（READ COMMITTED の行のロック）
  const [row] = await tx.select().from(notes).where(eq(notes.id, id)).for('no key update');
  if (!row) return null;
  const latestRevision = await revisionOf(tx, row.currentRevisionId);
  const published = await revisionOf(tx, row.publishedRevisionId);
  const shared = await sharedRevisionOf(tx, id);
  const people = await peopleOfNote(tx, id, row);
  const current: NoteForUpdate = {
    ownerId: row.ownerId,
    visibility: row.visibility,
    readers: people.readers,
    coEditors: people.coEditors,
    trashGeneration: row.trashGeneration,
    deletedAt: row.deletedAt,
    dailyDate: row.trashedDailyDate ?? row.dailyDate ?? undefined,
    version: row.version,
    title: row.title,
    tags: row.tags,
    emoji: row.emoji,
    aiGenerated: row.aiGenerated,
    body: row.body,
    relations: row.relations,
    sessionGeneration: row.sessionGeneration,
    session: openSession(row),
    latestRevision: latestRevision && {
      id: latestRevision.id,
      number: latestRevision.number,
      body: latestRevision.body,
      authorType: latestRevision.authorType,
      agentRevision: latestRevision.agentRevision,
    },
    publishedRevision: published && {
      id: published.id,
      number: published.number,
      title: published.title,
      tags: published.tags,
      emoji: published.emoji,
      aiGenerated: published.aiGenerated,
      body: published.body,
      relations: published.relations,
      authorType: published.authorType,
    },
    sharedRevision: shared,
    lastFeedAt: row.lastFeedAt,
  };
  return {
    current,
    outdated: row.status === 'outdated' ? { successorId: row.successorId } : null,
    draft: {
      title: row.title,
      tags: row.tags,
      emoji: row.emoji,
      aiGenerated: row.aiGenerated,
      body: row.body,
      relations: row.relations,
    },
    publishedRevisionId: row.publishedRevisionId,
  };
}

/** ノート noteId の版 revisionId を、at にほかの人に見せた版にする。share は 1 つ前に見せた版から足した・消した文字数 */
async function shareRevision(
  tx: Tx,
  noteId: string,
  revisionId: string,
  share: DiffStats,
  at: Date,
) {
  await tx
    .update(noteRevisions)
    .set({ sharedCharsAdded: share.added, sharedCharsRemoved: share.removed })
    .where(eq(noteRevisions.id, revisionId));
  await tx
    .update(notes)
    .set({ firstSharedAt: at })
    .where(and(eq(notes.id, noteId), isNull(notes.firstSharedAt)));
}

/** 同じ日のメモと同じ key のノートが別々にあれば、元の要求への応答を優先する */
async function existingCreation(tx: Tx, c: NoteCreation): Promise<NoteCreationResult> {
  const key = c.idempotency?.key;
  const match = or(
    key === undefined ? undefined : eq(notes.idempotencyKey, key),
    c.dailyDate === undefined ? undefined : eq(notes.dailyDate, c.dailyDate),
  );
  if (!match) throw new Error(`ノート ${c.id} を作れませんでした`);
  const rows = await tx
    .select({
      ...draftColumns,
      key: notes.idempotencyKey,
      fingerprint: notes.idempotencyFingerprint,
    })
    .from(notes)
    .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
    .where(and(eq(notes.ownerId, c.ownerId), match));
  const row = rows.find((r) => r.key === key) ?? rows[0];
  if (!row) throw new Error(`ノート ${c.id} と重なったノートが見つかりませんでした`);
  const { key: found, fingerprint, ...columns } = row;
  const draft = toDraft(columns);
  if (found !== key) return { kind: 'daily_exists', draft };
  if (fingerprint === null) throw new Error(`ノート ${row.id} に指紋がありません`);
  return { kind: 'exists', fingerprint, draft, trashed: row.deletedAt !== null };
}

/** ノートのタグを names に置き換える */
async function replaceTags(tx: Tx, noteId: string, names: string[]) {
  await tx.delete(noteTags).where(eq(noteTags.noteId, noteId));
  await addTags(tx, noteId, names);
}

/** ノートが使うファイルを、下書きと公開中の版（まだ公開していなければ null）の本文が使うものに、使う本文ごとに置き換える */
async function replaceAttachments(
  tx: Tx,
  noteId: string,
  bodies: { draft: string; published: string | null },
) {
  await tx.delete(noteAttachments).where(eq(noteAttachments.noteId, noteId));
  const rows = (['draft', 'published'] as const).flatMap((usedIn) =>
    attachmentIdsIn(bodies[usedIn] ?? '').map((attachmentId) => ({ noteId, attachmentId, usedIn })),
  );
  if (rows.length === 0) return;
  await tx.insert(noteAttachments).values(rows);
  await keepAttachments(
    tx,
    rows.map((row) => row.attachmentId),
  );
}

/** 本文に新しく入ったファイルを、書き入れた人（newAttachmentWriters）と一緒に記録する */
async function addAttachmentWriters(tx: Tx, noteId: string, writers: AttachmentWriter[]) {
  if (writers.length === 0) return;
  await tx
    .insert(noteAttachmentWriters)
    .values(writers.map((w) => ({ noteId, ...w })))
    .onConflictDoNothing();
}

/** 版を作り、その本文が使うファイルを記録する */
async function insertRevisions(tx: Tx, rows: ReturnType<typeof revisionRow>[]) {
  await tx.insert(noteRevisions).values(rows);
  const used = rows.flatMap(({ id: revisionId, body }) =>
    attachmentIdsIn(body).map((attachmentId) => ({ revisionId, attachmentId })),
  );
  // 版に写すのは保存前後の下書き。添付の未使用日時は下書きを書く replaceAttachments で解除する。
  if (used.length > 0) await tx.insert(revisionAttachments).values(used);
}

/**
 * ノートから出ているリンクを、links（リンク先とそのまわり）に置き換える。リンク先を決めたあとに完全に消えたノートへのリンクは書かない。
 * 行を書き換える前に、前のリンク先と新しいリンク先を ID の順に FOR KEY SHARE で押さえる。完全削除（purge）も消すノートを ID の順に
 * 押さえてからリンクの行を消すので、どちらかが先に全部終わり、互いに待ち合わない。リンク先の公開や編集は待たせない
 */
async function replaceLinks(
  tx: Tx,
  noteId: string,
  links: OutgoingLink[],
  relations: NoteRelation[],
) {
  const linked = tx
    .select({ id: noteLinks.targetNoteId })
    .from(noteLinks)
    .where(eq(noteLinks.sourceNoteId, noteId));
  const related = tx
    .select({ id: noteRelations.targetNoteId })
    .from(noteRelations)
    .where(eq(noteRelations.sourceNoteId, noteId));
  const relatedTo = [...new Set(relations.map(({ target }) => target.noteId))];
  const held = await tx
    .select({ id: notes.id })
    .from(notes)
    .where(
      or(
        inArray(notes.id, linked),
        inArray(notes.id, related),
        inArray(notes.id, [...links.map((l) => l.targetId), ...relatedTo]),
      ),
    )
    .orderBy(asc(notes.id))
    .for('key share');
  const existing = new Set(held.map((r) => r.id));
  await tx.delete(noteLinks).where(eq(noteLinks.sourceNoteId, noteId));
  const rows = links
    .filter(({ targetId }) => existing.has(targetId))
    .map(({ targetId, context }) => ({ sourceNoteId: noteId, targetNoteId: targetId, context }));
  if (rows.length > 0) await tx.insert(noteLinks).values(rows);
  await tx.delete(noteRelations).where(eq(noteRelations.sourceNoteId, noteId));
  const relatedRows = relatedTo
    .filter((id) => existing.has(id))
    .map((targetNoteId) => ({ sourceNoteId: noteId, targetNoteId }));
  if (relatedRows.length > 0) await tx.insert(noteRelations).values(relatedRows);
}

/** ノートの本文で呼んだ人を、mentions（人と、呼んだ所の一文）に置き換える */
async function replaceMentions(tx: Tx, noteId: string, mentions: NoteMention[]) {
  await tx.delete(noteMentions).where(eq(noteMentions.noteId, noteId));
  if (mentions.length === 0) return;
  await tx.insert(noteMentions).values(mentions.map((m) => ({ noteId, ...m })));
}

/**
 * 1 つのトランザクションで完全に消すノートの数。1 つの SQL に渡せる値は 65,535 個までなので、期限の来たノートを一度に消すと、
 * たまりすぎたときに失敗し続け、だれのノートも消えなくなる
 */
const PURGE_BATCH = 1000;

/**
 * ノートの保存。ノートのモジュールが持つテーブル（notes / note_revisions / tags / note_tags / note_links / note_relations / note_mentions / note_readers /
 * note_changes / note_attachments / revision_attachments）とアウトボックスを書く
 */
export class PostgresNoteRepository implements NoteRepository {
  constructor(private readonly db: Db) {}

  async create(c: NoteCreation): Promise<NoteCreationResult> {
    const sessionAt = c.history.kind === 'session' ? c.at : null;
    const revision = c.history.kind === 'revision' ? c.history.revision : null;
    return this.db.transaction(async (tx): Promise<NoteCreationResult> => {
      // 同じ持ち主の同じ key または同じ日のメモがあれば入れない。その行を書いているトランザクションがまだ終わっていなければ、
      // 終わるのを待ってから決めるので、同時に届いた作成も 1 つになる
      const inserted = await tx
        .insert(notes)
        .values({
          id: c.id,
          ownerId: c.ownerId,
          dailyDate: c.dailyDate,
          createdAsDailyNote: c.dailyDate !== undefined,
          createdByType: c.authorType,
          lastEditedByType: c.authorType,
          title: c.title,
          ...draftTags(c.tags),
          emoji: c.emoji,
          aiGenerated: c.aiGenerated,
          body: c.body,
          visibility: c.visibility,
          currentRevisionId: revision?.id ?? null,
          sessionEditorId: sessionAt && c.ownerId,
          sessionStartedAt: sessionAt,
          lastEditedAt: sessionAt,
          inheritedWriterIds: c.inheritedWriterIds,
          idempotencyKey: c.idempotency?.key ?? null,
          idempotencyFingerprint: c.idempotency?.fingerprint ?? null,
          createdAt: c.at,
          updatedAt: c.at,
        })
        .onConflictDoNothing()
        .returning({ id: notes.id });
      if (inserted.length === 0) return existingCreation(tx, c);

      if (revision)
        await insertRevisions(tx, [revisionRow(c.id, revision, { ...c, relations: [] }, c.at)]);
      await replaceAttachments(tx, c.id, { draft: c.body, published: null });
      await addAttachmentWriters(tx, c.id, c.attachmentWriters);
      if (c.readerIds.length > 0) await replacePeople(tx, noteReaders, c.id, c.readerIds);
      // 公開するまではほかの人に見えないので、タグも外部連携向けの変更履歴も書かない
      if (c.events.length > 0) await tx.insert(outboxEvents).values(c.events.map(outboxRow));
      // 応答の下書きも同じトランザクションで読む。終えてから読み直すと、ほかの画面の保存が混ざる
      const draft = await readDraft(tx, c.id);
      if (draft === null) throw new Error(`作ったノート ${c.id} を読めませんでした`);
      return { kind: 'created', draft };
    });
  }

  async update(
    id: string,
    decide: (current: NoteForUpdate | null) => NoteUpdateDecision,
  ): Promise<Decided<NoteUpdateDecision>> {
    if (!isUuid(id)) return { decision: decide(null), draft: null };
    return this.db.transaction(async (tx) => {
      const locked = await lockNote(tx, id);
      const decision = decide(locked?.current ?? null);
      if (decision.kind !== 'write' || locked === null)
        return { decision, draft: await readDraft(tx, id) };

      const u = decision.update;
      if (!(await closeApplied(tx, id, u)))
        return { decision: { kind: 'conflict' }, draft: await readDraft(tx, id) };
      const { history } = u;
      const written: DraftContent = {
        title: u.title,
        tags: u.tags,
        emoji: u.emoji,
        aiGenerated: u.aiGenerated,
        body: u.body,
        relations: u.relations,
      };
      await tx
        .update(notes)
        .set({
          ...written,
          ...draftTags(written.tags),
          // 自動保存は人、独立した版を作る書き込みはその版を書いた人
          lastEditedByType: history.kind === 'standalone' ? history.revision.authorType : 'human',
          version: u.version,
          ...(history.kind === 'standalone'
            ? { currentRevisionId: history.revision.id, ...closedSession }
            : {
                ...(locked.current.session === null && {
                  sessionGeneration: locked.current.sessionGeneration + 1,
                }),
                sessionEditorId: history.session.editorId,
                sessionStartedAt: history.session.startedAt,
                lastEditedAt: u.at,
              }),
          updatedAt: u.at,
        })
        .where(eq(notes.id, id));
      if (history.kind === 'standalone') {
        await insertRevisions(tx, [
          // 割り込まれた人の版には書く前の内容を、書き込みの版には書いた内容を写す
          ...(history.interrupted
            ? [revisionRow(id, history.interrupted, locked.draft, u.at)]
            : []),
          revisionRow(id, history.revision, written, u.at),
        ]);
      }
      await replaceAttachments(tx, id, {
        draft: u.body,
        published: locked.current.publishedRevision?.body ?? null,
      });
      if (u.filesWrittenBy !== null) {
        const writers = newAttachmentWriters(locked.draft.body, u.body, u.filesWrittenBy);
        await addAttachmentWriters(tx, id, writers);
      }
      // 下書きだけを変えたので、タグと外部連携向けの変更履歴は公開するまで変えない
      if (u.events.length > 0) await tx.insert(outboxEvents).values(u.events.map(outboxRow));
      return { decision, draft: await readDraft(tx, id) };
    });
  }

  async listOpenSessions(): Promise<OpenSessionEntry[]> {
    const rows = await this.db
      .select({
        noteId: notes.id,
        ownerId: notes.ownerId,
        sessionEditorId: notes.sessionEditorId,
        sessionStartedAt: notes.sessionStartedAt,
        lastEditedAt: notes.lastEditedAt,
      })
      .from(notes)
      .where(isNotNull(notes.sessionStartedAt));
    return rows.flatMap(({ noteId, ...row }) => {
      const session = openSession(row);
      return session === null ? [] : [{ noteId, session }];
    });
  }

  async closeSession(
    id: string,
    decide: (current: NoteForUpdate | null) => SessionClosing | null,
  ): Promise<Decided<SessionClosing | null>> {
    if (!isUuid(id)) return { decision: decide(null), draft: null };
    return this.db.transaction(async (tx) => {
      const locked = await lockNote(tx, id);
      const closing = decide(locked?.current ?? null);
      if (closing === null || locked === null)
        return { decision: closing, draft: await readDraft(tx, id) };

      const { revision, next } = closing;
      // 本文は変えないので、バージョン番号・更新日時・最後に書いた人・タグ・変更履歴はそのまま。公開中の版も変えない
      await tx
        .update(notes)
        .set({
          ...(revision && { currentRevisionId: revision.id }),
          ...closedSession,
          ...(next && {
            sessionGeneration: locked.current.sessionGeneration + 1,
            sessionEditorId: next.editorId,
            sessionStartedAt: next.startedAt,
          }),
        })
        .where(eq(notes.id, id));
      if (revision) {
        await insertRevisions(tx, [revisionRow(id, revision, locked.draft, closing.at)]);
      }
      if (closing.events.length > 0) {
        await tx.insert(outboxEvents).values(closing.events.map(outboxRow));
      }
      return { decision: closing, draft: await readDraft(tx, id) };
    });
  }

  async publish(
    id: string,
    decide: (
      current: NoteForUpdate | null,
      outdated: { successorId: string | null } | null,
    ) => NotePublishDecision,
  ): Promise<Decided<NotePublishDecision>> {
    if (!isUuid(id)) return { decision: decide(null, null), draft: null };
    return this.db.transaction(async (tx) => {
      const locked = await lockNote(tx, id);
      const visible = locked?.outdated?.successorId
        ? await visibleSuccessor(tx, locked.outdated.successorId, locked.current.ownerId)
        : null;
      const decision = decide(
        locked?.current ?? null,
        locked?.outdated ? { successorId: visible?.id ?? null } : null,
      );
      if (decision.kind !== 'publish' || locked === null)
        return { decision, draft: await readDraft(tx, id) };

      const p = decision.publication;
      const revisionId = p.revision?.id ?? locked.current.latestRevision?.id;
      if (revisionId === undefined) throw new Error(`ノート ${id} には公開する版がありません`);
      if (p.revision) {
        await insertRevisions(tx, [revisionRow(id, p.revision, locked.draft, p.at)]);
      }
      // 本文は変えないので、バージョン番号・更新日時はそのまま
      await tx
        .update(notes)
        .set({
          currentRevisionId: revisionId,
          publishedRevisionId: revisionId,
          publishedAt: p.at,
          firstPublishedAt: sql`coalesce(${notes.firstPublishedAt}, ${notes.publishedAt}, ${p.at.toISOString()}::timestamptz)`,
          ...closedSession,
          lastFeedAt: p.lastFeedAt,
          ...(p.access && { visibility: p.access.visibility }),
          ...(p.clearOutdated && NOT_OUTDATED),
        })
        .where(eq(notes.id, id));
      if (p.access) {
        await replacePeople(tx, noteReaders, id, p.access.readerIds);
        await replacePeople(tx, noteCoEditors, id, p.access.coEditorIds);
      }
      await tx
        .update(noteRevisions)
        .set({
          renderedHtml: p.renderedHtml,
          headings: p.headings,
          excerpt: p.excerpt,
          feedWorthy: p.feedWorthy,
        })
        .where(eq(noteRevisions.id, revisionId));
      if (p.share) await shareRevision(tx, id, revisionId, p.share, p.at);
      // 公開する版のタグと本文と関係は、版を作ったなら下書きのもの、作らなければ最新の版のもの
      const latest = p.revision ? null : await revisionOf(tx, revisionId);
      await replaceTags(tx, id, latest?.tags ?? locked.draft.tags);
      await replaceLinks(tx, id, p.links, latest?.relations ?? locked.draft.relations);
      await replaceMentions(tx, id, p.mentions);
      await replaceAttachments(tx, id, {
        draft: locked.draft.body,
        published: latest?.body ?? locked.draft.body,
      });
      await recordChanges(tx, [
        ...(p.access ? [{ noteId: id, kind: 'visibility' as const, at: p.at }] : []),
        { noteId: id, kind: 'publish', at: p.at },
      ]);
      if (p.events.length > 0) await tx.insert(outboxEvents).values(p.events.map(outboxRow));
      return { decision, draft: await readDraft(tx, id) };
    });
  }

  async changeAccess(
    id: string,
    decide: (current: NoteForUpdate | null) => NoteAccessDecision,
  ): Promise<Decided<NoteAccessDecision>> {
    if (!isUuid(id)) return { decision: decide(null), draft: null };
    return this.db
      .transaction(async (tx): Promise<Decided<NoteAccessDecision>> => {
        const locked = await lockNote(tx, id);
        const decision = decide(locked?.current ?? null);
        if (decision.kind !== 'write' || locked === null)
          return { decision, draft: await readDraft(tx, id) };

        const { expectedCommentVersion } = decision.change;
        if (
          expectedCommentVersion !== undefined &&
          (await lockCommentVersion(tx, id)) !== expectedCommentVersion
        ) {
          return {
            decision: { kind: 'target_changed', commentsChanged: true },
            draft: await readDraft(tx, id),
          };
        }

        // 本文は変えないので、バージョン番号・更新日時・セッション・公開中の版・タグ・リンクはそのまま
        const { visibility, readerIds, coEditorIds, at, trash, share, lastFeedAt, events } =
          decision.change;
        if (share) {
          if (locked.publishedRevisionId === null) {
            throw new Error(`ノート ${id} には、ほかの人に見せる公開中の版がありません`);
          }
          await shareRevision(tx, id, locked.publishedRevisionId, share, at);
        }
        await tx
          .update(notes)
          .set({
            visibility,
            trashGeneration: trash ? locked.current.trashGeneration + 1 : undefined,
            deletedAt: trash?.deletedAt ?? null,
            dailyDate: trash ? null : decision.change.restoreDailyDate,
            trashedDailyDate: trash ? notes.dailyDate : null,
            purgeAfter: trash?.purgeAfter ?? null,
            lastFeedAt,
            ...(widensAudience(locked.current, decision.change) && { audienceWidenedAt: at }),
          })
          .where(eq(notes.id, id));
        await replacePeople(tx, noteReaders, id, readerIds);
        await replacePeople(tx, noteCoEditors, id, coEditorIds);
        await recordChanges(tx, [
          { noteId: id, kind: trash === null ? 'visibility' : 'delete', at },
        ]);
        if (events.length > 0) await tx.insert(outboxEvents).values(events.map(outboxRow));
        return { decision, draft: await readDraft(tx, id) };
      })
      .catch((error: unknown) => {
        // 同じ日の作成や復元が並行した場合も、一意制約違反ならトランザクション全体が取り消されている。
        const cause = error instanceof Error ? error.cause : null;
        if (
          cause instanceof Error &&
          'constraint_name' in cause &&
          cause.constraint_name === 'notes_daily_date'
        ) {
          return { decision: { kind: 'target_changed' as const }, draft: null };
        }
        throw error;
      });
  }

  async transferPreview(fromId: string, viewerId: string) {
    const items = await this.db
      .select({
        number: notes.number,
        title: sql<
          string | null
        >`case when ${listedFor(viewerId)} then ${publishedRevisions.title} end`,
        changed: hasUnpublishedChanges,
      })
      .from(notes)
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(transferable(fromId))
      .orderBy(asc(notes.number));
    const publicBooks = await this.db
      .select({ id: books.id, title: books.title })
      .from(books)
      .where(and(eq(books.ownerId, fromId), eq(books.visibility, 'public')))
      .orderBy(asc(books.id));
    return {
      count: items.length,
      changed: items.filter((row) => row.changed).length,
      books: publicBooks.length,
      notes: items,
      publicBooks,
    };
  }

  async transferNotes({
    confirmed,
    fromId,
    toId,
    audit,
    detail,
  }: NoteTransfer): Promise<number | NoteTransferRefusal> {
    return this.db.transaction(async (tx) => {
      const { actorId, at } = audit;
      // 互いのノートを本の章にした 2 人を同時に引き継ぐと、双方が相手の章のロックを待つ。
      // 本も移す引き継ぎだけ、行を押さえる前からトランザクションの終わりまで 1 件ずつ扱う。
      if (confirmed)
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('note_transfers'), 0)`);
      // 確かめてから書き終えるまでに、有効に戻したり、無効にしたり、管理者から外したりできないようにする
      const people = await tx
        .select({ id: users.id, status: users.status, role: users.role })
        .from(users)
        .where(inArray(users.id, [fromId, toId, ...(actorId === null ? [] : [actorId])]))
        .orderBy(asc(users.id))
        .for('share');
      const person = (id: string | null) => people.find((p) => p.id === id);
      if (actorId !== null && !isActiveAdmin(person(actorId))) return 'actor_not_admin';
      if (person(fromId)?.status !== 'disabled') return 'owner_not_disabled';
      if (person(toId)?.status !== 'active') return 'recipient_not_active';

      const candidates = await tx
        .select({ id: notes.id, number: notes.number, changed: hasUnpublishedChanges })
        .from(notes)
        .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
        .where(transferable(fromId))
        .orderBy(asc(notes.id))
        .for('no key update', { of: notes });
      const locked = selectedNotes(candidates, confirmed?.expected);
      if (!locked) return 'transfer_changed';
      if (confirmed) {
        const { expected, to } = confirmed;
        if (
          expected.count !== locked.length ||
          expected.changed !== locked.filter((row) => row.changed).length
        )
          return 'transfer_changed';
        const bookIds = await transferPublicBooks(
          tx,
          fromId,
          toId,
          expected,
          sql`(${notes.id}=any(${sql.param(locked.map(({ id }) => id))}::uuid[]) or (${listedFor(toId)} and ${notes.publishedRevisionId} is not null))`,
        );
        if (typeof bookIds === 'string') return bookIds;
        if (bookIds.length) {
          await tx
            .insert(auditLogs)
            .values(auditRow({ ...audit, detail: JSON.stringify({ to, count: 0, bookIds }) }));
        }
      }
      if (locked.length === 0) return 0;
      const noteIds = locked.map(({ id }) => id);
      const ids = sql`${sql.param(noteIds)}::uuid[]`;
      await leaveUnpublished(tx, { noteIds, toId, at });

      // だれの記録もないファイルは持ち主が書き入れたものとみなす（writersOf）ので、持ち主を替える前に、前の持ち主の記録にする
      await tx.execute(sql`
        insert into ${noteAttachmentWriters} (note_id, attachment_id, writer_id)
        select used.note_id, used.attachment_id, ${fromId}::uuid
        from (
          select a.note_id, a.attachment_id from ${noteAttachments} a where a.note_id = any(${ids})
          union
          select r.note_id, a.attachment_id from ${revisionAttachments} a
          join ${noteRevisions} r on r.id = a.revision_id where r.note_id = any(${ids})
        ) used
        where not exists (
          select 1 from ${noteAttachmentWriters} w
          where w.note_id = used.note_id and w.attachment_id = used.attachment_id
        )`);
      await tx
        .update(notes)
        .set({
          ownerId: toId,
          dailyDate: null,
          trashedDailyDate: null,
          originalOwnerId: sql`coalesce(${notes.originalOwnerId}, ${notes.ownerId})`,
          pinned: false,
          // 人が記録されていないセッションは持ち主のものとみなす（openSession）ので、前の持ち主の記録にする
          sessionEditorId: sql`case when ${notes.sessionStartedAt} is not null then coalesce(${notes.sessionEditorId}, ${fromId}::uuid) end`,
          // 前の持ち主の作成の要求の記録。引き継いだ人の要求の key と重ならないように消す
          idempotencyKey: null,
          idempotencyFingerprint: null,
        })
        .where(sql`${notes.id} = any(${ids})`);
      await tx
        .delete(noteReaders)
        .where(and(sql`${noteReaders.noteId} = any(${ids})`, eq(noteReaders.userId, toId)));
      await tx
        .delete(noteCoEditors)
        .where(and(sql`${noteCoEditors.noteId} = any(${ids})`, eq(noteCoEditors.userId, toId)));
      // 1 つの SQL に渡せる引数の数に上限（65535）があるので、分けて書く
      for (let i = 0; i < locked.length; i += 1000) {
        const part = locked.slice(i, i + 1000);
        await recordChanges(
          tx,
          part.map(({ id }) => ({ noteId: id, kind: 'visibility', at })),
        );
        await tx
          .insert(outboxEvents)
          .values(part.map(({ id }) => outboxRow({ type: 'note.owner_changed', noteId: id })));
      }
      await tx.insert(auditLogs).values(auditRow({ ...audit, detail: detail(noteIds) }));
      return locked.length;
    });
  }

  async listChanges(afterSeq: number | null, limit: number): Promise<NoteChange[]> {
    const rows = await this.db
      .select()
      .from(noteChanges)
      .where(afterSeq === null ? undefined : gt(noteChanges.seq, afterSeq))
      .orderBy(asc(noteChanges.seq))
      .limit(limit);
    return rows.map((row) => ({ ...row, kind: changeKind(row.kind) }));
  }

  async latestChangeSeqs(ids: string[]): Promise<Map<string, number>> {
    const rows = await this.db
      .select({ noteId: noteChanges.noteId, seq: max(noteChanges.seq) })
      .from(noteChanges)
      .where(inArray(noteChanges.noteId, ids))
      .groupBy(noteChanges.noteId);
    return new Map(rows.map((row) => [row.noteId, row.seq ?? 0]));
  }

  async latestChangeSeq(): Promise<number> {
    // recordChanges が書き込みを直列にしているので、いま見える最大の seq より小さい行が後からコミットされることはない
    const [row] = await this.db.select({ seq: max(noteChanges.seq) }).from(noteChanges);
    return row?.seq ?? 0;
  }

  async listTrash(ownerId: string): Promise<TrashedNote[]> {
    const rows = await this.db
      .select({
        id: notes.id,
        number: notes.number,
        title: notes.title,
        trashGeneration: notes.trashGeneration,
        deletedAt: notes.deletedAt,
        purgeAfter: notes.purgeAfter,
        trashedDailyDate: notes.trashedDailyDate,
        visibility: notes.visibility,
        readers: draftColumns.readers,
        coEditors: draftColumns.coEditors,
        publishedRevision: publishedRevisions.number,
      })
      .from(notes)
      .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(and(eq(notes.ownerId, ownerId), isNotNull(notes.deletedAt)))
      .orderBy(desc(notes.deletedAt), desc(notes.id));
    // ゴミ箱に移すときは、削除日時と完全に消す予定の日時を一緒に書く
    return rows.flatMap(({ deletedAt, purgeAfter, trashedDailyDate, ...note }) =>
      deletedAt === null || purgeAfter === null
        ? []
        : [
            {
              ...note,
              deletedAt,
              purgeAfter,
              ...(trashedDailyDate && { dailyDate: trashedDailyDate }),
            },
          ],
    );
  }

  async draftBodyStarts(
    userId: string,
    ids: readonly string[],
    length: number,
  ): Promise<Map<string, string>> {
    const rows = await this.db
      .select({ id: notes.id, start: sql<string>`left(${notes.body}, ${length})` })
      .from(notes)
      .where(and(inArray(notes.id, [...ids]), or(eq(notes.ownerId, userId), draftShownTo(userId))));
    return new Map(rows.map(({ id, start }) => [id, start]));
  }

  async purgeTrashed(now: Date, eventsFor: (noteId: string) => DomainEvent[]): Promise<number> {
    let total = 0;
    for (;;) {
      const purged = await this.purge(lte(notes.purgeAfter, now), eventsFor);
      total += purged;
      if (purged < PURGE_BATCH) return total;
    }
  }

  async purgeTrashedNote(
    id: string,
    ownerId: string,
    eventsFor: (noteId: string) => DomainEvent[],
    trashGeneration: number,
  ): Promise<boolean | 'conflict'> {
    if (!isUuid(id)) return false;
    const result = await this.purge(
      and(eq(notes.id, id), eq(notes.ownerId, ownerId)),
      eventsFor,
      trashGeneration,
    );
    return result === 'conflict' ? result : result > 0;
  }

  /** ゴミ箱のノートのうち which に当たるものを、PURGE_BATCH 件まで完全に消し、消した数を返す */
  private purge(
    which: SQL | undefined,
    eventsFor: (noteId: string) => DomainEvent[],
  ): Promise<number>;
  private purge(
    which: SQL | undefined,
    eventsFor: (noteId: string) => DomainEvent[],
    generation: number,
  ): Promise<number | 'conflict'>;
  private purge(
    which: SQL | undefined,
    eventsFor: (noteId: string) => DomainEvent[],
    generation?: number,
  ): Promise<number | 'conflict'> {
    return this.db.transaction(async (tx) => {
      // 行をロックしながら選ぶ。戻す操作やほかの完全削除が行を押さえていれば、その終わりを待ってから条件を確かめ直すので
      // （READ COMMITTED の FOR UPDATE）、戻されたノートも、もう消えたノートも選ばない。ID の順に押さえるのは、消すノートへの
      // リンクを書いている公開（replaceLinks）と、互いに待ち合わないため
      const locked = await tx
        .select({ id: notes.id, trashGeneration: notes.trashGeneration })
        .from(notes)
        .where(and(isNotNull(notes.deletedAt), which))
        .orderBy(asc(notes.id))
        .limit(PURGE_BATCH)
        .for('update');
      if (generation !== undefined && locked.some((row) => row.trashGeneration !== generation))
        return 'conflict';
      const ids = locked.map((r) => r.id);
      if (ids.length === 0) return 0;
      await tx.delete(noteTags).where(inArray(noteTags.noteId, ids));
      await tx.delete(noteAttachments).where(inArray(noteAttachments.noteId, ids));
      await tx.delete(noteAttachmentWriters).where(inArray(noteAttachmentWriters.noteId, ids));
      await tx.delete(noteMentions).where(inArray(noteMentions.noteId, ids));
      await tx.delete(noteReaders).where(inArray(noteReaders.noteId, ids));
      await tx.delete(noteCoEditors).where(inArray(noteCoEditors.noteId, ids));
      await tx.delete(noteLinks).where(inArray(noteLinks.sourceNoteId, ids));
      // ほかのノートからのリンクの行も消す（バックリンクに数えない）。リンク元の公開中の版の HTML のリンクはそのまま残る
      await tx.delete(noteLinks).where(inArray(noteLinks.targetNoteId, ids));
      await tx
        .delete(noteRelations)
        .where(
          or(inArray(noteRelations.sourceNoteId, ids), inArray(noteRelations.targetNoteId, ids)),
        );
      await tx.delete(noteRevisions).where(inArray(noteRevisions.noteId, ids));
      // 外部連携向けの変更履歴（note_changes）はノートを外部キーにしていないので、そのまま残す
      await tx.delete(notes).where(inArray(notes.id, ids));
      const events = ids.flatMap(eventsFor);
      if (events.length > 0) await tx.insert(outboxEvents).values(events.map(outboxRow));
      return ids.length;
    });
  }

  async findById(id: string): Promise<Note | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select({
        ...summaryColumns,
        inherited: sql<boolean>`${notes.originalOwnerId} is not null and ${notes.originalOwnerId} <> ${notes.ownerId}`,
        body: publishedRevisions.body,
        renderedHtml: publishedRevisions.renderedHtml,
        headings: publishedRevisions.headings,
        // DB へ直接移したなどでこの列の空いた公開済みのノートでは、最後に公開した日時にする（公開し直すときも同じ）
        firstPublishedAt: sql<Date>`coalesce(${notes.firstPublishedAt}, ${listedAt})`.mapWith(
          notes.firstPublishedAt,
        ),
        deletedAt: notes.deletedAt,
        acceptsComments: notes.acceptsComments,
        successorId: notes.successorId,
        readerIds: sql<
          string[]
        >`array(select ${noteReaders.userId} from ${noteReaders} where ${noteReaders.noteId} = ${notes.id})`,
        coEditorIds: sql<
          string[]
        >`array(select ${noteCoEditors.userId} from ${noteCoEditors} where ${noteCoEditors.noteId} = ${notes.id})`,
      })
      .from(notes)
      .innerJoin(users, eq(users.id, notes.ownerId))
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(eq(notes.id, id));
    if (!row) return null;
    const { body, renderedHtml, headings, ...rest } = row;
    const {
      inherited,
      firstPublishedAt,
      deletedAt,
      acceptsComments,
      successorId,
      readerIds,
      coEditorIds,
      ...summary
    } = rest;
    // 公開するときに必ず HTML と見出しを書くので、公開中の版にはどちらもある
    if (renderedHtml === null || headings === null) {
      throw new Error(`ノート ${id} の公開中の版に HTML か見出しがありません`);
    }
    return {
      ...toSummary(summary),
      published: true,
      body,
      renderedHtml,
      headings,
      revision: summary.revision,
      ...(inherited ? { inherited } : {}),
      firstPublishedAt,
      deletedAt,
      acceptsComments,
      successorId,
      readerIds,
      coEditorIds,
    };
  }

  async findDraft(id: string): Promise<NoteDraft | null> {
    if (!isUuid(id)) return null;
    return readDraft(this.db, id);
  }

  async findDraftHead(id: string): Promise<DraftHead | null> {
    if (!isUuid(id)) return null;
    const { title, ownerId, coEditors, deletedAt } = draftColumns;
    const [row] = await this.db
      .select({ id: notes.id, number: notes.number, title, ownerId, coEditors, deletedAt })
      .from(notes)
      // 持ち主の列は使わないが、結合しないと共同編集者を読めない（peopleOf）
      .innerJoin(users, eq(users.id, notes.ownerId))
      .where(eq(notes.id, id));
    return row ?? null;
  }

  async listDrafts(q: DraftListQuery): Promise<DraftListPage> {
    const { after } = q;
    // 留めたものを先に並べないときは、どのノートも同じ組として並べる
    const pinned = sql`(${q.pinnedFirst ?? false}::boolean and ${notes.pinned})`;
    // 続きがあるかを知るために 1 件多く読む
    const rows = await this.db
      .select({ ...draftColumns, number: notes.number, dailyDate: notes.dailyDate })
      .from(notes)
      .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(
          q.state === 'co_editing'
            ? includesUser(noteCoEditors, q.userId)
            : eq(notes.ownerId, q.userId),
          isNull(notes.deletedAt),
          inDraftState(q.state ?? 'drafts'),
          q.tag === undefined ? undefined : sql`${tagKeyText(q.tag)} = any(${notes.tagKeys})`,
          q.title === undefined ? undefined : eq(notes.title, q.title),
          q.dailyDate === undefined
            ? undefined
            : and(eq(notes.ownerId, q.userId), eq(notes.dailyDate, q.dailyDate)),
          // 探すのは 1 人の書ける下書きだけなので、索引を作らずに持ち主か共同編集者で絞った行を読む
          ...(q.terms ?? []).map((term) =>
            containsTerm([notes.title, notes.body], term, q.wholeIdentifiers),
          ),
          after === undefined
            ? undefined
            : sql`(${pinned}, ${notes.updatedAt}, ${notes.id}) < (${after.pinned ?? false}::boolean, ${after.updatedAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
        ),
      )
      .orderBy(desc(pinned), desc(notes.updatedAt), desc(notes.id))
      .limit(q.limit + 1);
    const drafts = rows.slice(0, q.limit).map(({ number, dailyDate, ...row }) => ({
      ...toDraft(row),
      number,
      ...(dailyDate && row.ownerId === q.userId ? { dailyDate } : {}),
    }));
    const last = drafts.at(-1);
    return {
      drafts,
      next: rows.length > q.limit && last ? draftCursor(last, q) : null,
    };
  }

  async listTaskNotes(q: TaskNoteQuery): Promise<{ notes: TaskNote[]; next: NoteCursor | null }> {
    const { after } = q;
    const own = eq(notes.ownerId, q.userId);
    const writes = or(own, includesUser(noteCoEditors, q.userId));
    /** 書ける人には下書きを、読むだけの人には公開した版を見せる */
    const shown = <T>(draft: SQLWrapper, published: SQLWrapper) =>
      sql<T>`case when ${writes} then ${draft} else ${published} end`;
    const at = shown<Date>(notes.updatedAt, listedAt).mapWith(notes.updatedAt);
    const body = shown<string>(notes.body, publishedRevisions.body);
    // or でつなぐとすべてのノートを調べるので、候補の ID を索引ごとに集めて合わせる
    const assigned = and(
      sql`${notes.id} in (
        select ${notes.id} from ${notes} where ${own}
        union select ${noteCoEditors.noteId} from ${noteCoEditors} where ${noteCoEditors.userId} = ${q.userId}
        union select ${noteMentions.noteId} from ${noteMentions} where ${noteMentions.userId} = ${q.userId}
      )`,
      or(writes, listedFor(q.userId)),
    );
    // 続きがあるかを知るために 1 件多く読む
    const rows = await this.db
      .select({
        id: notes.id,
        owner: ownerColumns,
        title: shown<string>(notes.title, publishedRevisions.title),
        tags: shown<string[]>(notes.tags, publishedRevisions.tags),
        body,
        version: sql<number | null>`case when ${writes} then ${notes.version} end`,
        published: sql<boolean>`${notes.publishedRevisionId} is not null and ${notes.visibility} <> 'private'`,
        updatedAt: at,
      })
      .from(notes)
      .innerJoin(users, eq(users.id, notes.ownerId))
      .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(
          isNull(notes.deletedAt),
          q.assigned ? assigned : own,
          q.tag === undefined ? undefined : sql`${tagKeyText(q.tag)} = any(${notes.tagKeys})`,
          sql`strpos(${body}, '[ ]') > 0`,
          after === undefined
            ? undefined
            : sql`(${at}, ${notes.id}) < (${after.updatedAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
        ),
      )
      .orderBy(desc(at), desc(notes.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit).map((row) => ({ ...row, owner: toOwner(row.owner) }));
    const last = page.at(-1);
    return {
      notes: page,
      next: rows.length > q.limit && last ? { updatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  async listOwnDraftsAfter(
    ownerId: string,
    afterId: string | null,
    limit: number,
    ids?: string[],
  ): Promise<NoteDraft[]> {
    const rows = await this.db
      .select(draftColumns)
      .from(notes)
      .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(
          eq(notes.ownerId, ownerId),
          isNull(notes.deletedAt),
          afterId === null ? undefined : gt(notes.id, afterId),
          ids === undefined ? undefined : inArray(notes.id, ids.filter(isUuid)),
        ),
      )
      .orderBy(asc(notes.id))
      .limit(limit);
    return rows.map(toDraft);
  }

  async listOwnRestricted(ownerId: string, limit: number): Promise<RestrictedNote[]> {
    return this.db
      .select({
        id: notes.id,
        title: publishedRevisions.title,
        readers: peopleOf(noteReaders),
      })
      .from(notes)
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(
          eq(notes.ownerId, ownerId),
          isNull(notes.deletedAt),
          eq(notes.visibility, 'restricted'),
          exists(
            this.db
              .select({ id: noteReaders.userId })
              .from(noteReaders)
              .where(eq(noteReaders.noteId, notes.id)),
          ),
        ),
      )
      .orderBy(desc(notes.publishedAt), desc(notes.id))
      .limit(limit);
  }

  async countOwn(userId: string): Promise<OwnNoteCounts> {
    const own = and(eq(notes.ownerId, userId), isNull(notes.deletedAt));
    const countIn = (state: DraftState) =>
      sql<number>`count(*) filter (where ${inDraftState(state)})`.mapWith(Number);
    const name = sql<string>`unnest(${notes.tags})`;
    const [counts, tagCounts, coEditing] = await Promise.all([
      this.db
        .select({
          all: count(),
          unpublished: countIn('unpublished'),
          changed: countIn('changed'),
          public: countIn('public'),
          restricted: countIn('restricted'),
          private: countIn('private'),
        })
        .from(notes)
        .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
        .where(own),
      this.db.select({ name, count: count() }).from(notes).where(own).groupBy(name),
      this.db
        .select({ count: count() })
        .from(noteCoEditors)
        .innerJoin(notes, eq(notes.id, noteCoEditors.noteId))
        .where(and(eq(noteCoEditors.userId, userId), isNull(notes.deletedAt))),
    ]);
    return {
      ...(counts[0] ?? {
        all: 0,
        unpublished: 0,
        changed: 0,
        public: 0,
        restricted: 0,
        private: 0,
      }),
      co_editing: coEditing[0]?.count ?? 0,
      tags: tagCounts.map((tag) => ({ ...tagOf(tag.name), count: tag.count })),
    };
  }

  async setPinned(id: string, ownerId: string, pinned: boolean): Promise<boolean> {
    if (!isUuid(id)) return false;
    const updated = await this.db
      .update(notes)
      .set({ pinned })
      .where(and(eq(notes.id, id), eq(notes.ownerId, ownerId), isNull(notes.deletedAt)))
      .returning({ id: notes.id });
    return updated.length > 0;
  }

  async setRelationHidden(
    id: string,
    ownerId: string,
    relationId: string,
    hidden: boolean,
  ): Promise<boolean> {
    if (!isUuid(id)) return false;
    const others = sql`array_remove(${notes.hiddenRelationIds}, ${relationId})`;
    const updated = await this.db
      .update(notes)
      .set({ hiddenRelationIds: hidden ? sql`array_append(${others}, ${relationId})` : others })
      .where(and(eq(notes.id, id), eq(notes.ownerId, ownerId), isNull(notes.deletedAt)))
      .returning({ id: notes.id });
    return updated.length > 0;
  }

  async setStatus(
    id: string,
    ownerId: string,
    change: StatusChange,
    at: Date,
  ): Promise<OutdatedState | SuccessorError | null> {
    if (!isUuid(id)) return null;
    return this.db.transaction(async (tx) => {
      const target = change.successorId;
      if (target != null) {
        // 離れた2か所から同時につないでも、片方の案内を確定してからもう片方をたどる。
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('note_successors'), 0)`);
        await tx
          .select({ id: notes.id })
          .from(notes)
          .where(inArray(notes.id, [id, target]))
          .orderBy(asc(notes.id))
          .for('no key update');
      }
      // 行をロックしてから比べ、同じ切り替えが同時に届いても変更履歴に残すのを 1 回だけにする（強さは lockNote と同じ）
      const [current] = await tx
        .select({ status: notes.status, successorId: notes.successorId })
        .from(notes)
        .where(and(eq(notes.id, id), eq(notes.ownerId, ownerId), isNull(notes.deletedAt)))
        .for('no key update');
      if (current === undefined) return null;
      const links = new Map<string, { successorId: string | null }>();
      let revision: number | null = null;
      if (target != null) {
        const [chosen] = await tx
          .select({ revision: publishedRevisions.number })
          .from(notes)
          .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
          .where(and(eq(notes.id, target), listedFor(ownerId)));
        revision = chosen?.revision ?? null;
        if (chosen) {
          // 読めないノートに着いたらその先を取得しない。既存の循環は UNION で止める。
          const rows = await tx.execute<{ id: string; successorId: string | null }>(sql`
            with recursive chain as (
              select id, successor_id from notes where id = ${target} and ${listedFor(ownerId)}
              union
              select notes.id, notes.successor_id from notes join chain c on notes.id = c.successor_id
              where notes.published_revision_id is not null and ${listedFor(ownerId)}
            )
            select id, successor_id as "successorId" from chain
          `);
          for (const row of rows) links.set(row.id, row);
        }
      }
      if (
        (change.status === 'normal' || change.expectedSuccessorId === null) &&
        current.successorId &&
        !links.has(current.successorId)
      ) {
        const visible = await visibleSuccessor(tx, current.successorId, ownerId);
        if (visible) links.set(visible.id, visible);
      }
      const error = checkSuccessor(id.toLowerCase(), current, change, revision, links, (noteId) =>
        links.has(noteId),
      );
      if (error) return error;
      const next = changedStatus(current, change);
      if (next === current) return current;
      await tx.update(notes).set(next).where(eq(notes.id, id));
      await recordChanges(tx, [{ noteId: id, kind: 'status', at }]);
      await tx.insert(outboxEvents).values(outboxRow({ type: 'note.status_changed', noteId: id }));
      return next;
    });
  }

  async setAcceptsComments(
    id: string,
    ownerId: string,
    acceptsComments: boolean,
  ): Promise<boolean> {
    if (!isUuid(id)) return false;
    const updated = await this.db
      .update(notes)
      .set({ acceptsComments })
      .where(and(eq(notes.id, id), eq(notes.ownerId, ownerId), isNull(notes.deletedAt)))
      .returning({ id: notes.id });
    return updated.length > 0;
  }

  async list(q: NoteListQuery): Promise<NoteListPage> {
    const { after } = q;
    // 続きがあるかを知るために 1 件多く読む
    const rows = await this.db
      .select(summaryColumns)
      .from(notes)
      .innerJoin(users, eq(users.id, notes.ownerId))
      .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(
          this.listedBy(q),
          after === undefined
            ? undefined
            : sql`(${listedAt}, ${notes.id}) < (${after.updatedAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
        ),
      )
      .orderBy(desc(listedAt), desc(notes.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit).map(toSummary);
    const last = page.at(-1);
    return {
      notes: page,
      next: rows.length > q.limit && last ? { updatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  async listIds(q: NoteIdsQuery): Promise<string[]> {
    const rows = this.db
      .select({ id: notes.id })
      .from(notes)
      .innerJoin(users, eq(users.id, notes.ownerId))
      .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(
          this.listedBy(q),
          q.sharedUntil === undefined
            ? undefined
            : sql`${sharedAt} <= ${q.sharedUntil.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(desc(listedAt), desc(notes.id));
    return (await (q.limit === undefined ? rows : rows.limit(q.limit))).map((row) => row.id);
  }

  /** 一覧の絞り込みの条件。users と公開中の版（publishedRevisions）を結合した問い合わせで使う */
  private listedBy(q: NoteListFilter): SQL | undefined {
    return and(
      listedFor(q.readableBy),
      q.noteIds === undefined ? undefined : anyOf(q.noteIds),
      q.publishedOnly ? isNotNull(notes.publishedRevisionId) : undefined,
      q.publicOnly ? eq(notes.visibility, 'public') : undefined,
      q.ownerHandle === undefined ? undefined : eq(users.handle, q.ownerHandle),
      q.tag === undefined ? undefined : inArray(notes.id, this.taggedAny([q.tag])),
      q.updatedSince === undefined
        ? undefined
        : sql`${listedAt} >= ${q.updatedSince.toISOString()}::timestamptz`,
      q.followed === undefined ? undefined : this.followedBy(q.followed),
      q.muted === undefined ? undefined : this.notMuted(q.muted, q.readableBy),
      q.unread === undefined
        ? undefined
        : and(
            ne(notes.ownerId, q.readableBy),
            noneOf(q.unread.readNoteIds),
            // sharedAt >= since と同じ意味。同じ式に sharedUntil の上限も付くと、PostgreSQL は残る行を 1/200 と見積もり、利用者の表をノートの数だけ読み直す
            or(
              sql`${listedAt} >= ${q.unread.since.toISOString()}::timestamptz`,
              gte(notes.audienceWidenedAt, q.unread.since),
            ),
          ),
      q.excludeAiGenerated ? not(summaryColumns.aiGenerated) : undefined,
    );
  }

  /** 持ち主が ownerIds のだれかか、公開中の版のタグ（note_tags）に tags のどれかがあるノート。どちらも空なら偽 */
  private followedBy({ ownerIds, tags: keys }: { ownerIds: string[]; tags: TagKey[] }): SQL {
    const byOwner = ownerIds.length === 0 ? undefined : inArray(notes.ownerId, ownerIds);
    const byTag = keys.length === 0 ? undefined : inArray(notes.id, this.taggedAny(keys));
    return or(byOwner, byTag) ?? sql`false`;
  }

  /** muted のどれにも当たらないか、readableBy のノート。muted が空なら絞らない */
  private notMuted({ tags: keys, authorIds, noteIds }: Muted, readableBy: string): SQL | undefined {
    const visible = and(
      authorIds.length === 0 ? undefined : notInArray(notes.ownerId, authorIds),
      keys.length === 0 ? undefined : notInArray(notes.id, this.taggedAny(keys)),
      noteIds.length === 0 ? undefined : noneOf(noteIds),
    );
    return visible && or(eq(notes.ownerId, readableBy), visible);
  }

  /** 公開中の版に keys のどれかのタグが付いたノートの ID */
  private taggedAny(keys: TagKey[]) {
    return this.db
      .select({ noteId: noteTags.noteId })
      .from(noteTags)
      .innerJoin(tags, eq(tags.id, noteTags.tagId))
      .where(inArray(tags.key, keys.map(tagKeyText)));
  }

  async findSuccessorStep(id: string, fromOwnerId: string, viewerId: string) {
    if (!isUuid(id)) return null;
    // 長い案内でも本文を読み込まず、両方の閲覧権限を同じ問い合わせで確かめる。
    const [step] = await this.db
      .select({
        id: notes.id,
        title: publishedRevisions.title,
        status: notes.status,
        ownerId: notes.ownerId,
        successorId: notes.successorId,
      })
      .from(notes)
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(and(eq(notes.id, id), listedFor(fromOwnerId), listedFor(viewerId)));
    return step ?? null;
  }

  async findSummaries(ids: string[], readableBy: string): Promise<NoteSummary[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .select(summaryColumns)
      .from(notes)
      .innerJoin(users, eq(users.id, notes.ownerId))
      .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(and(inArray(notes.id, ids.filter(isUuid)), listedFor(readableBy)));
    return rows.map(toSummary);
  }

  async findOwnedIds(ids: string[], ownerId: string): Promise<string[]> {
    const rows = await this.db
      .select({ id: notes.id })
      .from(notes)
      .where(and(anyOf(ids.filter(isUuid)), eq(notes.ownerId, ownerId)));
    return rows.map(({ id }) => id);
  }

  async findPublishedBodies(ids: string[], readableBy: string): Promise<PublishedBody[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .select({
        id: notes.id,
        revision: publishedRevisions.number,
        body: publishedRevisions.body,
        headings: publishedRevisions.headings,
      })
      .from(notes)
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(and(inArray(notes.id, ids.filter(isUuid)), listedFor(readableBy)));
    return rows.map(({ headings, ...row }) => {
      // 公開するときに必ず見出しを書くので、公開中の版にはある（findById と同じ）
      if (headings === null) throw new Error(`ノート ${row.id} の公開中の版に見出しがありません`);
      return { ...row, headings };
    });
  }

  async listPublicAfter(afterNumber: number, limit: number): Promise<PublicNote[]> {
    const rows = await this.db
      .select({ ...summaryColumns, body: publishedRevisions.body })
      .from(notes)
      .innerJoin(users, eq(users.id, notes.ownerId))
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(gt(notes.number, afterNumber), eq(notes.visibility, 'public'), isNull(notes.deletedAt)),
      )
      .orderBy(asc(notes.number))
      .limit(limit);
    return rows.map(({ body, ...row }) => ({ ...toSummary(row), body }));
  }

  async countTags({
    readableBy,
    author,
    publicOnly,
    keys,
  }: TagCountQuery): Promise<TagNameCount[]> {
    // 全体の集計では、相関副問い合わせの見積費用が高くなり、PostgreSQL が JIT に時間を使うことがある。
    // 著者やタグで絞ると、読める人や共同編集者に指定されたノートをまとめて引く方が遅いことがある。
    const assigned = author === undefined && keys === undefined ? includesUserInBulk : includesUser;
    // タグはそのタグのノートがなくなっても行が残るので、読む人に並べるノートとの結合で数え、0 件のタグを除く
    const rows = await this.db
      .select({ name: noteTags.name, count: count() })
      .from(tags)
      .innerJoin(noteTags, eq(noteTags.tagId, tags.id))
      .innerJoin(notes, eq(notes.id, noteTags.noteId))
      .innerJoin(users, eq(users.id, notes.ownerId))
      .where(
        and(
          listedForUsing(readableBy, assigned),
          author === undefined ? undefined : eq(users.handle, author),
          publicOnly ? eq(notes.visibility, 'public') : undefined,
          // 利用状況などで多くのタグを渡されても値の数の上限に当たらないよう、1 つの配列で渡す
          keys === undefined
            ? undefined
            : sql`${tags.key} = any(${sql.param(keys.map(tagKeyText))}::text[])`,
        ),
      )
      .groupBy(tags.key, noteTags.name);
    return rows.map((row) => ({ ...tagOf(row.name), count: row.count }));
  }

  async latestPublicLink(
    fromOwnerId: string,
    toOwnerId: string,
  ): Promise<{ from: NoteRef; to: NoteRef } | null> {
    const [target, targetRevisions] = [
      alias(notes, 'target_notes'),
      alias(noteRevisions, 'target_revisions'),
    ];
    const [row] = await this.db
      .select({
        from: { id: notes.id, title: publishedRevisions.title },
        to: { id: target.id, title: targetRevisions.title },
      })
      .from(noteLinks)
      .innerJoin(notes, eq(notes.id, noteLinks.sourceNoteId))
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .innerJoin(target, eq(target.id, noteLinks.targetNoteId))
      .innerJoin(targetRevisions, eq(targetRevisions.id, target.publishedRevisionId))
      .where(
        and(
          eq(notes.ownerId, fromOwnerId),
          eq(notes.visibility, 'public'),
          isNull(notes.deletedAt),
          eq(target.ownerId, toOwnerId),
          eq(target.visibility, 'public'),
          isNull(target.deletedAt),
        ),
      )
      .orderBy(desc(listedAt), desc(notes.id), desc(target.id))
      .limit(1);
    return row ?? null;
  }

  async listAuthors(q: Parameters<NoteRepository['listAuthors']>[0]): Promise<AuthorCount[]> {
    const noteCount = count();
    const rows = await this.db
      .select({
        id: users.id,
        handle: users.handle,
        displayName: users.displayName,
        count: noteCount,
      })
      .from(notes)
      .innerJoin(users, eq(users.id, notes.ownerId))
      .where(
        and(
          listedFor(q.readableBy),
          ne(users.status, 'disabled'),
          authorNameMatches(q.text, q.exact),
        ),
      )
      .groupBy(users.id)
      .orderBy(desc(noteCount), sql`${users.handle} collate "C"`)
      .limit(q.limit);
    return rows.map((row) => ({ ...row, disabled: false }));
  }

  async resolveLinks(
    refs: NoteLinkRef[],
    readableBy: string | null,
    writers: string[] = [],
  ): Promise<NoteLink[]> {
    const linkable = and(
      readableBy === null ? listedForAnyone : listedFor(readableBy),
      ...writers.map(listedFor),
    );
    const titles = refs.flatMap((r) => (r.kind === 'title' ? [r.title] : []));
    const numbers = refs.flatMap((r) => (r.kind === 'number' ? [r.number] : []));
    const ids = refs.flatMap((r) => (r.kind === 'id' && isUuid(r.id) ? [r.id] : []));
    const byTitle =
      titles.length === 0
        ? []
        : await this.db
            .select({
              title: publishedRevisions.title,
              id: sql<string | null>`case when count(*) = 1 then min(${notes.id}::text) end`,
            })
            .from(notes)
            .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
            .where(and(inArray(publishedRevisions.title, titles), linkable))
            .groupBy(publishedRevisions.title);
    const byId =
      ids.length === 0
        ? []
        : await this.db
            .select({ id: notes.id })
            .from(notes)
            .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
            .where(and(inArray(notes.id, ids), linkable));
    // 番号は ID と同じく、読む人に並ぶ公開したノートだけを選ぶ
    const byNumber =
      numbers.length === 0
        ? []
        : await this.db
            .select({ number: notes.number, id: notes.id })
            .from(notes)
            .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
            .where(and(inArray(notes.number, numbers), linkable));
    const titleTargets = new Map(byTitle.map((r) => [r.title, r.id]));
    const numberTargets = new Map(byNumber.map((r) => [r.number, r.id]));
    const linkableIds = new Set(byId.map((r) => r.id));
    return refs.map((ref): NoteLink => {
      if (ref.kind === 'title') {
        const targetId = titleTargets.get(ref.title);
        return targetId === null
          ? { ...ref, targetId, unresolved: 'ambiguous' }
          : { ...ref, targetId: targetId ?? null };
      }
      if (ref.kind === 'number') return { ...ref, targetId: numberTargets.get(ref.number) ?? null };
      return { ...ref, targetId: linkableIds.has(ref.id) ? ref.id : null };
    });
  }

  async listBacklinks(targetId: string, readableBy: string): Promise<Backlink[]> {
    if (!isUuid(targetId)) return [];
    // リンクの行は公開するたびに公開中の版と同じトランザクションで作り直すので、いまある行のまわりは公開中の版のもの。
    // リンク元とリンク先の組は 1 行なので、リンク元ごとに 1 件になる
    const rows = await this.db
      .select({
        ...summaryColumns,
        publishedNumber: publishedRevisions.number,
        context: noteLinks.context,
      })
      .from(noteLinks)
      .innerJoin(notes, eq(notes.id, noteLinks.sourceNoteId))
      .innerJoin(users, eq(users.id, notes.ownerId))
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(eq(noteLinks.targetNoteId, targetId), ne(notes.id, targetId), listedFor(readableBy)),
      )
      .orderBy(desc(listedAt), desc(notes.id));
    return rows.map(({ publishedNumber, context, ...summary }) => ({
      note: toSummary(summary),
      revision: publishedNumber,
      context,
    }));
  }

  async listOutgoingLinks(sourceId: string, readableBy: string): Promise<LinkedNote[]> {
    if (!isUuid(sourceId)) return [];
    const rows = await this.db
      .select({
        ...summaryColumns,
        publishedNumber: publishedRevisions.number,
        context: noteLinks.context,
      })
      .from(noteLinks)
      .innerJoin(notes, eq(notes.id, noteLinks.targetNoteId))
      .innerJoin(users, eq(users.id, notes.ownerId))
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(eq(noteLinks.sourceNoteId, sourceId), ne(notes.id, sourceId), listedFor(readableBy)),
      )
      .orderBy(desc(listedAt), desc(notes.id));
    return rows.map(({ publishedNumber, context, ...summary }) => ({
      note: toSummary(summary),
      revision: publishedNumber,
      context,
    }));
  }

  async listRelations(noteId: string, readableBy: string): Promise<PublishedRelation[]> {
    if (!isUuid(noteId)) return [];
    const declaring = alias(noteRevisions, 'declaring');
    const source = alias(notes, 'source_note');
    const columns = { ...summaryColumns, publishedNumber: publishedRevisions.number };
    const others = (on: SQL | undefined) =>
      this.db
        .select({ ...columns, relations: declaring.relations })
        .from(noteRelations)
        .innerJoin(source, eq(source.id, noteRelations.sourceNoteId))
        .innerJoin(declaring, eq(declaring.id, source.publishedRevisionId))
        .innerJoin(notes, on)
        .innerJoin(users, eq(users.id, notes.ownerId))
        .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId));
    const [targets, sources, [asked]] = await Promise.all([
      others(eq(notes.id, noteRelations.targetNoteId)).where(
        and(eq(noteRelations.sourceNoteId, noteId), listedFor(readableBy)),
      ),
      others(eq(notes.id, noteRelations.sourceNoteId))
        .where(and(eq(noteRelations.targetNoteId, noteId), listedFor(readableBy)))
        .orderBy(desc(listedAt), desc(notes.id)),
      this.db.select({ hidden: notes.hiddenRelationIds }).from(notes).where(eq(notes.id, noteId)),
    ]);
    const hidden = new Set(asked?.hidden);
    const byId = new Map(targets.map((row) => [row.id, row]));
    const published = ({
      relations: _,
      publishedNumber,
      ...summary
    }: (typeof targets)[number]) => ({
      note: toSummary(summary),
      revision: publishedNumber,
    });
    return [
      // 相手ごとの行は、どれも起点の同じ版の関係をすべて持つ
      ...(targets[0]?.relations ?? []).flatMap((relation) => {
        const row = byId.get(relation.target.noteId);
        return row
          ? [{ ...published(row), direction: 'outgoing' as const, relation, hidden: false }]
          : [];
      }),
      ...sources.flatMap((row) =>
        row.relations
          .filter(({ target }) => target.noteId === noteId)
          .map((relation) => ({
            ...published(row),
            direction: 'incoming' as const,
            relation,
            hidden: hidden.has(relation.id),
          })),
      ),
    ];
  }

  async listMentions(noteId: string): Promise<NoteMention[]> {
    if (!isUuid(noteId)) return [];
    return this.db
      .select({ userId: noteMentions.userId, sentence: noteMentions.sentence })
      .from(noteMentions)
      .where(eq(noteMentions.noteId, noteId));
  }

  async findPublishedByTitles(titles: string[], readableBy: string): Promise<PublishedNote[]> {
    if (titles.length === 0) return [];
    const rows = await this.db
      .select({ ...summaryColumns, publishedNumber: publishedRevisions.number })
      .from(notes)
      .innerJoin(users, eq(users.id, notes.ownerId))
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(
          // 題ごとに引数を作る in (…) は引数の数の上限（65535）に当たるので、配列 1 つで渡す
          sql`${publishedRevisions.title} = any(${sql.param(titles)}::text[])`,
          listedFor(readableBy),
        ),
      );
    return rows.map(({ publishedNumber, ...summary }) => ({
      note: toSummary(summary),
      revision: publishedNumber,
    }));
  }

  async findLinkPreviews(ids: string[], readableBy: string): Promise<LinkPreview[]> {
    const valid = ids.filter(isUuid);
    if (valid.length === 0) return [];
    const rows = await this.db
      .select({ ...summaryColumns, excerpt: publishedRevisions.excerpt })
      .from(notes)
      .innerJoin(users, eq(users.id, notes.ownerId))
      .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(and(inArray(notes.id, valid), listedFor(readableBy)));
    return rows.map(({ excerpt, ...summary }) => ({ note: toSummary(summary), excerpt }));
  }

  async findRevisionNumbers(revisionIds: string[]): Promise<Map<string, number>> {
    const valid = revisionIds.filter(isUuid);
    if (valid.length === 0) return new Map();
    const rows = await this.db
      .select({ id: noteRevisions.id, number: noteRevisions.number })
      .from(noteRevisions)
      .where(inArray(noteRevisions.id, valid));
    return new Map(rows.map((r) => [r.id, r.number]));
  }

  async hasSharedNotes(ownerId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: noteRevisions.id })
      .from(noteRevisions)
      .innerJoin(notes, eq(notes.id, noteRevisions.noteId))
      .where(and(eq(notes.ownerId, ownerId), isNotNull(noteRevisions.sharedCharsAdded)))
      .limit(1);
    return rows.length > 0;
  }

  async countBacklinks(targetIds: string[], readableBy: string): Promise<Map<string, number>> {
    const ids = targetIds.filter(isUuid);
    if (ids.length === 0) return new Map();
    // listBacklinks と同じく、リンクの行のリンク元を読む人に並べるノートに絞る
    const rows = await this.db
      .select({ targetId: noteLinks.targetNoteId, count: countDistinct(noteLinks.sourceNoteId) })
      .from(noteLinks)
      .innerJoin(notes, eq(notes.id, noteLinks.sourceNoteId))
      .where(
        and(
          inArray(noteLinks.targetNoteId, ids),
          ne(noteLinks.sourceNoteId, noteLinks.targetNoteId),
          listedFor(readableBy),
        ),
      )
      .groupBy(noteLinks.targetNoteId);
    return new Map(rows.map((r) => [r.targetId, r.count]));
  }

  async countHumanRevisionsByDay(
    authorId: string,
    since: Date,
    timeZone: string,
  ): Promise<DayCount[]> {
    // 作者と作った時刻の索引（note_revisions_author_day）で読む
    const day = sql<string>`${dayIn(noteRevisions.createdAt, timeZone)}::text`;
    return this.db
      .select({ day, count: count() })
      .from(noteRevisions)
      .where(
        and(
          eq(noteRevisions.authorId, authorId),
          eq(noteRevisions.authorType, 'human'),
          gte(noteRevisions.createdAt, since),
        ),
      )
      .groupBy(day);
  }

  async listRevisions(noteId: string, scope: RevisionScope): Promise<RevisionSummary[]> {
    if (!isUuid(noteId)) return [];
    // ノートと番号の一意の索引（note_revisions_note_number）を逆にたどる
    const rows = await this.db
      .select(revisionSummaryColumns(scope))
      .from(noteRevisions)
      .innerJoin(users, eq(users.id, noteRevisions.authorId))
      .where(and(eq(noteRevisions.noteId, noteId), inScope(scope)))
      .orderBy(desc(noteRevisions.number));
    return rows.map(toRevision);
  }

  async findRevision(
    noteId: string,
    number: number,
    scope: RevisionScope,
    withHtml = false,
  ): Promise<Revision | null> {
    if (!isRevisionNumber(noteId, number)) return null;
    const [row] = await this.db
      .select({
        ...revisionSummaryColumns(scope),
        tags: noteRevisions.tags,
        emoji: noteRevisions.emoji,
        aiGenerated: noteRevisions.aiGenerated,
        body: noteRevisions.body,
        relations: noteRevisions.relations,
        ...(withHtml ? { renderedHtml: noteRevisions.renderedHtml } : {}),
      })
      .from(noteRevisions)
      .innerJoin(users, eq(users.id, noteRevisions.authorId))
      .where(
        and(eq(noteRevisions.noteId, noteId), eq(noteRevisions.number, number), inScope(scope)),
      );
    return row ? toRevision(row) : null;
  }

  async sharedPublishedRevisions(versions: ReadonlyMap<string, number>) {
    const pairs = [...versions].flatMap(([id, number]) =>
      isRevisionNumber(id, number)
        ? [and(eq(noteRevisions.noteId, id), eq(noteRevisions.number, number))]
        : [],
    );
    if (!pairs.length) return new Set<string>();
    const rows = await this.db
      .select({ id: noteRevisions.noteId })
      .from(noteRevisions)
      .where(and(isNotNull(noteRevisions.renderedHtml), inScope('shared'), or(...pairs)));
    return new Set(rows.map((row) => row.id));
  }

  async isPublishedRevision(
    noteId: string,
    number: number,
    scope: RevisionScope,
  ): Promise<boolean> {
    if (!isRevisionNumber(noteId, number)) return false;
    const rows = await this.db
      .select({ id: noteRevisions.id })
      .from(noteRevisions)
      .where(
        and(
          eq(noteRevisions.noteId, noteId),
          eq(noteRevisions.number, number),
          // 変換した HTML は、公開したことのある版だけが持つ
          isNotNull(noteRevisions.renderedHtml),
          inScope(scope),
        ),
      );
    return rows.length > 0;
  }

  async usedAttachmentIds(ids: string[]): Promise<string[]> {
    const inBodies = this.db
      .select({ id: noteAttachments.attachmentId })
      .from(noteAttachments)
      .where(inArray(noteAttachments.attachmentId, ids));
    const inRevisions = this.db
      .select({ id: revisionAttachments.attachmentId })
      .from(revisionAttachments)
      .where(inArray(revisionAttachments.attachmentId, ids));
    return (await union(inBodies, inRevisions)).map((r) => r.id);
  }

  async listTokenWrites(
    userId: string,
    tokenId: string,
    since: Date | null,
  ): Promise<TokenWrittenNote[]> {
    if (!isUuid(tokenId)) return [];
    const byToken = and(
      eq(noteRevisions.tokenId, tokenId),
      since === null ? undefined : gte(noteRevisions.createdAt, since),
    );
    const { noteId, number, trigger, createdAt } = noteRevisions;
    // トークンでない版（token_id が null）では byToken が null になるので、偽にそろえてから否定する
    const others = sql`not coalesce(${byToken}, false)`;
    const written = this.db
      .select({
        noteId,
        latest: sql<number>`max(${number})`.as('latest'),
        before: sql<number | null>`max(${number}) filter (where ${others})`.as('before'),
        numbers: sql`array_agg(${number})`.as('numbers'),
        restoredSince:
          sql<boolean>`coalesce(max(${number}) filter (where ${others} and ${trigger} = 'restore'), 0) > max(${number}) filter (where ${byToken})`.as(
            'restored_since',
          ),
        writtenAt: sql`max(${createdAt}) filter (where ${byToken})`.as('written_at'),
      })
      .from(noteRevisions)
      .where(inArray(noteId, this.db.select({ noteId }).from(noteRevisions).where(byToken)))
      .groupBy(noteId)
      .as('written');
    const before = alias(noteRevisions, 'before_revisions');
    // 前の版がなければ、中核の EMPTY_CONTENT（何も書いていないノート）と比べる
    const contentBefore: ContentColumns = {
      title: sql`coalesce(${before.title}, '')`,
      tags: sql`coalesce(${before.tags}, '{}')`,
      emoji: before.emoji,
      aiGenerated: sql`coalesce(${before.aiGenerated}, false)`,
      body: sql`coalesce(${before.body}, '')`,
      relations: sql`coalesce(${before.relations}, '[]')`,
    };
    return this.db
      .select({
        id: notes.id,
        number: notes.number,
        title: notes.title,
        updatedAt: notes.updatedAt,
        createdByType: notes.createdByType,
        editing: sql<boolean>`${notes.sessionStartedAt} is not null`,
        latestRevision: written.latest,
        revisionBefore: written.before,
        beforeMoved: sql<boolean>`${written.latest} - coalesce(${written.before}, 0)
          > (select count(*) from unnest(${written.numbers}) n where n > coalesce(${written.before}, 0))`,
        restoredSince: written.restoredSince,
        draftAsBefore: sameContent(notes, contentBefore),
        publishedRevision: publishedRevisions.number,
        publishedAsBefore: sql<boolean>`coalesce(${sameContent(publishedRevisions, contentBefore)}, false)`,
      })
      .from(written)
      .innerJoin(notes, eq(notes.id, written.noteId))
      .leftJoin(before, and(eq(before.noteId, written.noteId), eq(before.number, written.before)))
      .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(draftShownTo(userId))
      .orderBy(desc(written.writtenAt), desc(notes.id));
  }

  async isAttachmentListedFor(
    { id: attachmentId, uploaderId }: Pick<Attachment, 'id' | 'uploaderId'>,
    readableBy: string,
  ): Promise<boolean> {
    if (!isUuid(attachmentId)) return false;
    const writersWhere = (condition?: SQL) =>
      exists(
        this.db
          .select({ writerId: noteAttachmentWriters.writerId })
          .from(noteAttachmentWriters)
          .where(
            and(
              eq(noteAttachmentWriters.noteId, notes.id),
              eq(noteAttachmentWriters.attachmentId, attachmentId),
              condition,
            ),
          ),
      );
    const [row] = await this.db
      .select({ noteId: noteAttachments.noteId })
      .from(noteAttachments)
      .innerJoin(notes, eq(notes.id, noteAttachments.noteId))
      .where(
        and(
          eq(noteAttachments.attachmentId, attachmentId),
          // writtenIn と同じ判定。だれの記録もなければ、持ち主が書き入れたものとする
          or(
            writersWhere(eq(noteAttachmentWriters.writerId, uploaderId)),
            and(eq(notes.ownerId, uploaderId), not(writersWhere())),
          ),
          // isBodyShownTo と同じ判定
          or(
            and(eq(noteAttachments.usedIn, 'published'), listedFor(readableBy)),
            and(eq(noteAttachments.usedIn, 'draft'), draftShownTo(readableBy)),
          ),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async listAttachmentWriters(noteId: string): Promise<AttachmentWriter[]> {
    if (!isUuid(noteId)) return [];
    const { attachmentId, writerId } = noteAttachmentWriters;
    return this.db
      .select({ attachmentId, writerId })
      .from(noteAttachmentWriters)
      .where(eq(noteAttachmentWriters.noteId, noteId));
  }

  async listWriters(noteId: string): Promise<string[]> {
    if (!isUuid(noteId)) return [];
    const rows = await this.db
      .select({ id: noteRevisions.authorId })
      .from(noteRevisions)
      .where(eq(noteRevisions.noteId, noteId))
      .union(
        this.db
          .select({ id: sql<string>`unnest(${notes.inheritedWriterIds})` })
          .from(notes)
          .where(eq(notes.id, noteId)),
      );
    return rows.map((row) => row.id);
  }

  async listPublished(ownerId: string): Promise<(NoteSummary & { inherited: boolean })[]> {
    const rows = await this.db
      .select({ ...summaryColumns, originalOwnerId: notes.originalOwnerId })
      .from(notes)
      .innerJoin(users, eq(users.id, notes.ownerId))
      .leftJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
      .where(
        and(
          eq(notes.ownerId, ownerId),
          isNotNull(notes.publishedRevisionId),
          isNull(notes.deletedAt),
        ),
      )
      .orderBy(desc(listedAt), desc(notes.id));
    return rows.map(({ originalOwnerId, ...row }) => ({
      ...toSummary(row),
      inherited: originalOwnerId !== null && originalOwnerId !== ownerId,
    }));
  }
}

/** PostgreSQL の integer（版の番号の列）の最大値 */
const INTEGER_MAX = 2_147_483_647;

/** 版の番号の列と比べられる値か。integer の範囲を超える数を送ると、PostgreSQL が値の範囲の誤りで断る */
const isRevisionNumber = (noteId: string, number: number) =>
  isUuid(noteId) && Number.isInteger(number) && number >= 1 && number <= INTEGER_MAX;

/** scope の範囲の版か。shared ならほかの人に見せた版だけ */
const inScope = (scope: RevisionScope) =>
  scope === 'all' ? undefined : isNotNull(noteRevisions.sharedCharsAdded);

/**
 * scope の範囲で版の一覧に並べる内容（RevisionSummary）を読む列。noteRevisions と書いた人の users を結合して読み、toRevision で直す。
 * 追加・削除文字数は、all なら 1 つ前の版と、shared なら 1 つ前に見せた版と比べたもの（inScope で絞るので、見せた版の文字数の列は null にならない）
 */
const revisionSummaryColumns = (scope: RevisionScope) => ({
  number: noteRevisions.number,
  title: noteRevisions.title,
  author: ownerColumns,
  authorType: noteRevisions.authorType,
  trigger: noteRevisions.trigger,
  ...(scope === 'all'
    ? { charsAdded: noteRevisions.charsAdded, charsRemoved: noteRevisions.charsRemoved }
    : {
        charsAdded: sql<number>`${noteRevisions.sharedCharsAdded}`,
        charsRemoved: sql<number>`${noteRevisions.sharedCharsRemoved}`,
      }),
  startedAt: noteRevisions.startedAt,
  endedAt: noteRevisions.endedAt,
  createdAt: noteRevisions.createdAt,
  agentRevision: noteRevisions.agentRevision,
});

/** revisionSummaryColumns で読んだ行の、書いた人を直す */
const toRevision = <T extends { author: OwnerRow }>(row: T) => ({
  ...row,
  author: toOwner(row.author),
});

type ContentColumns = Record<
  'title' | 'tags' | 'emoji' | 'aiGenerated' | 'body' | 'relations',
  SQLWrapper
>;

/** 題・タグ・絵文字・AI 生成の印・本文・関係がすべて同じか。中核の sameContent と同じ決まり */
const sameContent = (a: ContentColumns, b: ContentColumns) =>
  sql<boolean>`(${a.title} = ${b.title} and ${a.tags} = ${b.tags}
    and ${a.emoji} is not distinct from ${b.emoji}
    and ${a.aiGenerated} = ${b.aiGenerated} and ${a.body} = ${b.body}
    and ${a.relations} = ${b.relations})`;

/**
 * 下書きに公開中の版と違う内容があるか。notes と公開中の版（publishedRevisions）を結合して読む。
 * 中核の publishNote と同じ決まり。公開したことがあれば題・タグ（並びも）・絵文字・AI 生成の印・本文・関係（並びも）で比べ、なければ書いたものがあるか
 */
const hasUnpublishedChanges = sql<boolean>`case when ${notes.publishedRevisionId} is null
  then ${notes.sessionStartedAt} is not null or ${notes.currentRevisionId} is not null
  else not ${sameContent(notes, publishedRevisions)} end`;

/**
 * 公開中の版と違う内容に、公開のあとに AI が書いたものが残っているか。AI が書くか人が前の版に戻すと必ず版ができるので、最新の版で決まる。
 * 本文の比較は長いほど重いので、番号のほうを先に見る
 */
const hasUnpublishedAgentEdits = sql<boolean>`(case when (
    select ${noteRevisions.agentRevision} from ${noteRevisions}
    where ${noteRevisions.id} = ${notes.currentRevisionId}
  ) > coalesce(${publishedRevisions.number}, 0) then ${hasUnpublishedChanges} else false end)`;

/** listDrafts の state に当たるノートか。notes と公開中の版（publishedRevisions）を結合して読む */
const inDraftState = (state: DraftState): SQL | undefined => {
  switch (state) {
    case 'drafts':
      return or(inDraftState('unpublished'), inDraftState('changed'));
    case 'unpublished':
      return isNull(notes.publishedRevisionId);
    case 'changed':
      return and(isNotNull(notes.publishedRevisionId), hasUnpublishedChanges);
    case 'public':
    case 'restricted':
    case 'private':
      return and(isNotNull(notes.publishedRevisionId), eq(notes.visibility, state));
    case 'all':
    case 'co_editing':
      return sql`true`;
  }
};

/** users の行を NoteOwner の形にする */
const ownerJson = sql`json_build_object('id', ${users.id}, 'handle', ${users.handle},
  'displayName', ${users.displayName}, 'disabled', ${users.status} = 'disabled')`;

/**
 * 持ち主が指定した人（読める人か共同編集者）。ユーザー名の文字コードの順。
 * notes にほかの表を結合した select で使う（1 つの表だけを読むと Drizzle が列に表の名前を付けず、notes.id が users.id と取り違えられる）
 */
const peopleOf = (table: typeof noteReaders | typeof noteCoEditors) =>
  sql<NoteOwner[]>`coalesce((
    select json_agg(${ownerJson}
      order by ${users.handle} collate "C")
    from ${table} join ${users} on ${users.id} = ${table.userId}
    where ${table.noteId} = ${notes.id}), '[]')`;

/** 持ち主と共同編集者だけが見る下書き（NoteDraft）を読む列。notes と公開中の版（publishedRevisions）を結合して読む */
const draftColumns = {
  trashGeneration: notes.trashGeneration,
  inherited: sql<boolean>`${notes.originalOwnerId} is not null and ${notes.originalOwnerId} <> ${notes.ownerId}`,
  id: notes.id,
  ownerId: notes.ownerId,
  visibility: notes.visibility,
  readers: peopleOf(noteReaders),
  coEditors: peopleOf(noteCoEditors),
  // 編集セッションが開いていれば、編集している人（人の列が空なら持ち主。openSession と同じ）と日時
  editor: sql<NoteOwner | null>`(
    select ${ownerJson}
    from ${users}
    where ${notes.sessionStartedAt} is not null
      and ${users.id} = coalesce(${notes.sessionEditorId}, ${notes.ownerId}))`,
  sessionGeneration: notes.sessionGeneration,

  sessionStartedAt: notes.sessionStartedAt,
  lastEditedAt: notes.lastEditedAt,
  deletedAt: notes.deletedAt,
  title: notes.title,
  tags: notes.tags,
  emoji: notes.emoji,
  aiGenerated: notes.aiGenerated,
  body: notes.body,
  relations: notes.relations,
  version: notes.version,
  publishedRevision: publishedRevisions.number,
  hasUnpublishedChanges,
  hasUnpublishedAgentEdits,
  relationsChanged: sql<boolean>`${notes.relations} <> coalesce(${publishedRevisions.relations}, '[]')`,
  pinned: notes.pinned,
  acceptsComments: notes.acceptsComments,
  status: notes.status,
  createdByType: notes.createdByType,
  lastEditedByType: notes.lastEditedByType,
  updatedAt: notes.updatedAt,
};

/** ids のどれかのノートと、どれでもないノート。ミュートしたノートも読んだノートも増え続けるので、値の数だけ引数を作らず、1 つの配列で渡す */
const anyOf = (ids: string[]) => sql`${notes.id} = any(${sql.param(ids)}::uuid[])`;
const noneOf = (ids: string[]) => sql`${notes.id} <> all(${sql.param(ids)}::uuid[])`;

type DraftRow = Omit<NoteDraft, 'editing'> & {
  editor: NoteOwner | null;
  sessionGeneration: number;
  sessionStartedAt: Date | null;
  lastEditedAt: Date | null;
};

/** draftColumns で読んだ行を下書きにする */
const toDraft = ({
  inherited,
  editor,
  sessionGeneration,
  sessionStartedAt: startedAt,
  lastEditedAt,
  ...draft
}: DraftRow) => ({
  ...draft,
  ...(inherited ? { inherited } : {}),
  editing:
    editor === null || startedAt === null
      ? null
      : { generation: sessionGeneration, editor, startedAt, lastEditedAt },
});

const includesUserInBulk: typeof includesUser = (table, userId) =>
  sql`${notes.id} in (select ${table.noteId} from ${table} where ${table.userId} = ${userId})`;

/** だれにでも並べるノートか。中核の isPublic と同じ判定（公開中の版があるかは別に確かめる） */
const listedForAnyone = and(isNull(notes.deletedAt), eq(notes.visibility, 'public'));

/** 下書きを userId の人に見せるノートか。中核の isDraftShownTo と同じ判定 */
const draftShownTo = (userId: string) =>
  and(isNull(notes.deletedAt), or(eq(notes.ownerId, userId), includesUser(noteCoEditors, userId)));

/** 一覧の並びと updatedAt に使う日時。公開したノートは公開した日時、まだ公開していないノートは下書きを更新した日時 */
const listedAt = sql<Date>`coalesce(${notes.publishedAt}, ${notes.updatedAt})`.mapWith(
  notes.updatedAt,
);

/** 公開したか、読める人を増やした日時のうち、あとのほう（greatest は空を飛ばす） */
const sharedAt = sql`greatest(${listedAt}, ${notes.audienceWidenedAt})`;

/**
 * ノートの見出し（NoteSummary）を読む列。notes と持ち主の users と公開中の版（publishedRevisions）を結合して読む。
 * 公開したノートは公開中の版の内容を、まだ公開していないノートは下書きの題と AI 生成の印を見せる
 */
const summaryColumns = {
  id: notes.id,
  number: notes.number,
  owner: ownerColumns,
  published: sql<boolean>`${notes.publishedRevisionId} is not null`,
  title: sql<string>`coalesce(${publishedRevisions.title}, ${notes.title})`,
  // 公開中の版のタグ（付けた順）。まだ公開していなければない
  tags: sql<string[]>`coalesce(${publishedRevisions.tags}, '{}')`,
  // 公開中の版の絵文字。付けていないノートと、まだ公開していないノートは null
  emoji: publishedRevisions.emoji,
  aiGenerated: sql<boolean>`coalesce(${publishedRevisions.aiGenerated}, ${notes.aiGenerated})`,
  revision: publishedRevisions.number,
  visibility: notes.visibility,
  status: notes.status,
  createdByType: notes.createdByType,
  lastEditedByType: sql<
    'human' | 'agent'
  >`coalesce(${publishedRevisions.authorType}, ${notes.lastEditedByType})`,
  createdAt: notes.createdAt,
  updatedAt: listedAt,
};

type SummaryRow = Omit<NoteSummary, 'owner'> & { owner: OwnerRow };

const toSummary = ({ owner, ...note }: SummaryRow): NoteSummary => ({
  ...note,
  owner: toOwner(owner),
});

/**
 * 外部連携向けの変更履歴に足す。seq は INSERT で決まりコミットの順とは限らないので、
 * 同じキーのロックをコミットまで持ち、note_changes への書き込みをトランザクションをまたいで直列にする。
 * こうすると小さい seq の行が後からコミットされることがなく、GET /changes が取りこぼさない
 */
async function recordChanges(tx: Tx, changes: (typeof noteChanges.$inferInsert)[]): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('note_changes'), 0)`);
  await tx.insert(noteChanges).values(changes);
}

/** note_changes の kind（text）を中核の種類にする。書くのはこのファイルだけなので、ほかの値は壊れた行 */
function changeKind(kind: string): NoteChange['kind'] {
  if (kind === 'publish' || kind === 'visibility' || kind === 'delete' || kind === 'status') {
    return kind;
  }
  throw new Error(`変更履歴の種類 ${kind} を読めません`);
}

/** 公開していない変更を移すノートに、読める人か共同編集者を写す */
async function copyPeople(tx: Tx, table: typeof noteReaders | typeof noteCoEditors, moved: SQL) {
  await tx.execute(sql`
    insert into ${table} (note_id, user_id)
    select moved.to_id, people.user_id
    from ${moved} join ${table} people on people.note_id = moved.from_id where moved.changed`);
}

/**
 * 引き継ぐノートのうち、まだほかの人に見せていないもの（公開していない変更と、見せていない版）を、前の持ち主の未公開のノートに移し、
 * 引き継ぐノートの下書きを公開中の版に戻す。書いた人の知らない間に、新しい持ち主に見せないため。
 * 読む口ごとに隠すのではなくノートから外すので、あとから足した口からも出ない。
 * 新しい持ち主がもとから共同編集者なら、どれも前から読めるので移さない。
 * 公開していない変更があれば、共同編集者も続きを書けるよう、移した先に公開範囲と人を写し、下書きへの修正提案とレビューと、人に頼んだ原稿の確認も一緒に移す。
 * 履歴だけなら、いちばん新しい版を下書きにした本人だけのノートにする。下書きへの修正提案は消し、レビューは、いまの本文で頼んだものだけを残す。
 * ノートの行をロックしてから呼ぶ
 */
async function leaveUnpublished(
  tx: Tx,
  { noteIds, toId, at }: { noteIds: string[]; toId: string; at: Date },
): Promise<void> {
  const unseen = and(
    eq(noteRevisions.noteId, notes.id),
    ne(noteRevisions.id, notes.publishedRevisionId),
    isNull(noteRevisions.sharedCharsAdded),
  );
  const handed = await tx
    .select({
      id: notes.id,
      changed: hasUnpublishedChanges,
      hasUnseen: sql<boolean>`${exists(tx.select({ id: noteRevisions.id }).from(noteRevisions).where(unseen))}`,
    })
    .from(notes)
    .innerJoin(publishedRevisions, eq(publishedRevisions.id, notes.publishedRevisionId))
    .where(
      and(
        sql`${notes.id} = any(${sql.param(noteIds)}::uuid[])`,
        not(includesUser(noteCoEditors, toId)),
      ),
    );
  const unchanged = handed.filter(({ changed }) => !changed).map(({ id }) => id);
  await dropDraftSuggestions(tx, unchanged);
  await dropUnseenReviews(tx, unchanged);
  // 書きかけが残っていなくても、開いている編集セッションは閉じ、引き継いだ人を待たせない
  await tx
    .update(notes)
    .set({ sessionEditorId: null, sessionStartedAt: null, lastEditedAt: null })
    .where(inArray(notes.id, unchanged));
  const split = handed
    .filter(({ changed, hasUnseen }) => changed || hasUnseen)
    .map((note) => ({ ...note, keptId: uuidV7Ids.newId() }));
  if (split.length === 0) return;

  const moved = sql`unnest(
    ${sql.param(split.map(({ id }) => id))}::uuid[],
    ${sql.param(split.map(({ keptId }) => keptId))}::uuid[],
    ${sql.param(split.map(({ changed }) => changed))}::boolean[]
  ) as moved(from_id, to_id, changed)`;
  const now = sql`${at.toISOString()}::timestamptz`;
  await tx.execute(sql`
    insert into ${notes} (
      id, owner_id, created_by_type, last_edited_by_type, title, tags, tag_keys, emoji, ai_generated, body, relations,
      visibility, accepts_comments, version, session_generation, session_editor_id, session_started_at, last_edited_at,
      current_revision_id, inherited_writer_ids, created_at, updated_at
    )
    select moved.to_id, n.owner_id, n.created_by_type, n.last_edited_by_type, n.title, n.tags, n.tag_keys, n.emoji,
      n.ai_generated, n.body, n.relations,
      case when moved.changed then n.visibility else 'private' end, n.accepts_comments, n.version, n.session_generation,
      case when moved.changed then n.session_editor_id end,
      case when moved.changed then n.session_started_at end,
      case when moved.changed then n.last_edited_at end,
      (select r.id from ${noteRevisions} r
        where r.note_id = n.id and r.id <> n.published_revision_id and r.shared_chars_added is null
        order by r.number desc limit 1),
      n.inherited_writer_ids || array(select distinct r.author_id from ${noteRevisions} r where r.note_id = n.id),
      n.created_at, n.updated_at
    from ${moved} join ${notes} n on n.id = moved.from_id`);
  // 移した版を書いた人の文も公開中の版に残っていることがあるので、書いた人としては残す
  await tx.execute(sql`
    update ${notes} n set
      current_revision_id = n.published_revision_id,
      version = n.version + moved.changed::integer,
      updated_at = case when moved.changed then ${now} else n.updated_at end,
      session_editor_id = null, session_started_at = null, last_edited_at = null,
      inherited_writer_ids = n.inherited_writer_ids
        || array(select distinct r.author_id from ${noteRevisions} r where r.note_id = n.id)
    from ${moved} where n.id = moved.from_id`);
  await resetDrafts(
    tx,
    split.map(({ id, keptId, changed }) => (changed ? id : keptId)),
  );
  await tx.execute(sql`
    update ${noteRevisions} r set note_id = moved.to_id
    from ${moved} join ${notes} n on n.id = moved.from_id
    where r.note_id = moved.from_id and r.id <> n.published_revision_id and r.shared_chars_added is null`);
  await tx.execute(sql`
    insert into ${noteAttachmentWriters} (note_id, attachment_id, writer_id)
    select moved.to_id, w.attachment_id, w.writer_id
    from ${moved} join ${noteAttachmentWriters} w on w.note_id = moved.from_id`);
  await tx.execute(sql`
    update ${noteAttachments} a set note_id = moved.to_id
    from ${moved} where moved.changed and a.note_id = moved.from_id and a.used_in = 'draft'`);
  await tx.execute(sql`
    insert into ${noteAttachments} (note_id, attachment_id, used_in)
    select a.note_id, a.attachment_id, 'draft'::note_body
    from ${moved} join ${noteAttachments} a on a.note_id = moved.from_id and a.used_in = 'published'
    where moved.changed
    union all
    select n.id, a.attachment_id, 'draft'::note_body
    from ${moved} join ${notes} n on n.id = moved.to_id
      join ${revisionAttachments} a on a.revision_id = n.current_revision_id
    where not moved.changed`);
  for (const table of [noteReaders, noteCoEditors]) await copyPeople(tx, table, moved);
  await moveDraftSuggestions(tx, moved);
  await moveReviews(tx, moved);
  await movePeerReviews(tx, moved);
}

/** ids のノートの下書きを、current_revision_id の版の内容にする */
async function resetDrafts(tx: Tx, ids: string[]): Promise<void> {
  const reset = await tx.execute<{ id: string; tags: string[] }>(sql`
    update ${notes} n set
      title = r.title, emoji = r.emoji, ai_generated = r.ai_generated, body = r.body, relations = r.relations,
      last_edited_by_type = r.author_type
    from ${noteRevisions} r
    where n.id = any(${sql.param(ids)}::uuid[]) and r.id = n.current_revision_id
    returning n.id, r.tags`);
  for (const { id, tags: names } of reset) {
    await tx.update(notes).set(draftTags(names)).where(eq(notes.id, id));
  }
}

const transferable = (fromId: string) =>
  and(
    eq(notes.ownerId, fromId),
    isNull(notes.deletedAt),
    isNotNull(notes.publishedRevisionId),
    ne(notes.visibility, 'private'),
  );
