import { createHash } from 'node:crypto';
import {
  type connectedNote,
  dateTimeInput,
  type draftRelation,
  type hiddenRelation,
  type noteConnections,
  type noteDraft,
  type noteFormat,
  type note as noteSchema,
  type noteSummary,
  type trashedNote,
} from '@knowledge/contract';
import {
  accessOf,
  addCoEditor,
  addReader,
  type ContentScan,
  changeRelations,
  changeTaskMarks,
  changeVisibility,
  countOpenTextSuggestions,
  createNote,
  type DraftEdit,
  type DraftRelation,
  duplicateNote,
  type EditedBody,
  editDraft,
  findSuccessor,
  getDraft,
  getDraftRelations,
  getDraftSections,
  getNote,
  getPublicNote,
  getTaskMarks,
  type HiddenRelation,
  hideRelation,
  type LikeState,
  type ListConnectionsResult,
  lineAround,
  listBacklinks,
  listConnections,
  listHiddenRelations,
  listMuted,
  listNotes,
  listTrash,
  muteNote,
  mutesNote,
  type Note,
  type NoteCursor,
  type NoteDraft,
  type NoteSummary,
  noteLinkCards,
  notePermissions,
  noteSection,
  type PublishedNote,
  previewLinks,
  previewMarkdown,
  publishNote,
  purgeNote,
  recordNoteRead,
  recordView,
  removeCoEditor,
  removeReader,
  restoreNote,
  reviewBookmark,
  type Successor,
  scanContent,
  setAcceptsComments,
  setBookmark,
  setLike,
  setNoteStatus,
  setPin,
  type TrashListItem,
  takeOverEditing,
  titleCandidates,
  trashNote,
  trashScope,
  unreadFilter,
  updateNote,
  type Viewer,
} from '@knowledge/core';
import { ORPCError } from '@orpc/server';
import { z } from 'zod';
import { requireScope, requireSession, signedIn, webReader } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { cursorCodec } from './cursor.js';
import { idempotencyOf } from './idempotency.js';
import { linkCardImageUrl } from './link-cards.js';

/**
 * 中核のノートの見出しを、一覧・検索・ノートの応答に共通の形にする。いいねとコメントの数は含めない
 * （ノートの取得はいいねを likes で返し、コメントは別に読む。変更の一覧は、どちらも変更にならないので持たない）
 */
export function baseSummaryOutput(
  note: NoteSummary,
): Omit<z.input<typeof noteSummary>, keyof ReactionCounts> {
  return {
    id: note.id,
    number: note.number,
    published: note.published,
    title: note.title,
    tags: note.tags,
    emoji: note.emoji,
    aiGenerated: note.aiGenerated,
    author: note.owner,
    visibility: note.visibility,
    status: note.status,
    createdByType: note.createdByType,
    lastEditedByType: note.lastEditedByType,
    createdAt: note.createdAt.toISOString(),
    updatedAt: note.updatedAt.toISOString(),
  };
}

/** ノートの画面のパス。結果を根拠として示すときの URL にする */
export const notePath = (id: string): string => `/notes/${encodeURIComponent(id)}`;

/** 一覧の見出しに付ける、反応の数 */
type ReactionCounts = Pick<z.input<typeof noteSummary>, 'likeCount' | 'commentCount'>;

/** 中核のノートの見出しを、一覧の形（いいねとコメントの数を含む）にする */
export function toSummaryOutput(
  note: NoteSummary,
  counts: ReactionCounts,
): z.input<typeof noteSummary> {
  return { ...baseSummaryOutput(note), ...counts };
}

/** ノートの見出しを、一覧の形にする関数（summaryOutputs が返す） */
export type ToSummaryOutput = (note: NoteSummary) => z.input<typeof noteSummary>;

/**
 * 一覧に並べるノートのいいねとコメントの数を、それぞれ 1 回でまとめて数え、見出しを一覧の形にする関数を返す。ノートの数だけ数えに行かない
 */
export async function summaryOutputs(
  deps: Pick<AppDeps, 'likes' | 'comments'>,
  notes: NoteSummary[],
): Promise<ToSummaryOutput> {
  const ids = [...new Set(notes.map((note) => note.id))];
  const [likes, comments] = await Promise.all([
    deps.likes.countMany(ids),
    deps.comments.countMany(ids),
  ]);
  return (note) =>
    toSummaryOutput(note, {
      likeCount: likes.get(note.id) ?? 0,
      commentCount: comments.get(note.id) ?? 0,
    });
}

/** ノートの応答のうち、読む人ごとに変わる値。いいねの数と自分のいいね・自分のブックマーク・自分のミュート・読める新しいノート */
interface ReaderState {
  successor: Successor | null;
  likes: LikeState;
  bookmarked: boolean;
  muted: boolean;
}

/** viewer から見た、いいね・ブックマーク・ミュートの状態と、代わりに読む新しいノートを読む */
export async function readerStateOf(
  deps: Pick<AppDeps, 'likes' | 'bookmarks' | 'follows' | 'notes'>,
  viewer: Viewer,
  note: Pick<Note, 'id' | 'owner' | 'successorId'>,
): Promise<ReaderState> {
  const [likes, bookmarked, muted, successor] = await Promise.all([
    deps.likes.count(note.id, viewer.userId),
    deps.bookmarks.has(viewer.userId, note.id),
    mutesNote(deps, viewer.userId, note.id),
    findSuccessor(deps, viewer, note),
  ]);
  return { likes, bookmarked, muted, successor };
}

/**
 * 中核のノートを、viewer から見た応答の形にする。format で Markdown の原文と変換済みの HTML のどちらを含めるかを決める
 */
export function toNoteOutput(
  note: Note,
  { likes, bookmarked, muted, successor }: ReaderState,
  viewer: Viewer,
  format: z.infer<typeof noteFormat>,
): z.input<typeof noteSchema> {
  return {
    ...baseSummaryOutput(note),
    published: true,
    revision: note.revision,
    inherited: note.inherited,
    firstPublishedAt: note.firstPublishedAt.toISOString(),
    ...(format === 'markdown' || format === 'both' ? { markdown: note.body } : {}),
    ...(format === 'html' || format === 'both' ? { html: note.renderedHtml } : {}),
    headings: note.headings.map(({ depth, text, anchor }) => ({ depth, text, anchor })),
    likes,
    bookmarked,
    muted,
    acceptsComments: note.acceptsComments,
    successor,
    permissions: notePermissions(accessOf(note), viewer),
  };
}

/** 中核の下書きを応答の形にする。secrets は draft を調べた結果で、見つけた秘密情報を警告として付ける */
function toDraftOutput(draft: NoteDraft, secrets: ContentScan): z.input<typeof noteDraft> {
  return {
    id: draft.id,
    title: draft.title,
    tags: draft.tags,
    emoji: draft.emoji,
    aiGenerated: draft.aiGenerated,
    markdown: draft.body,
    visibility: draft.visibility,
    readers: draft.readers,
    coEditors: draft.coEditors,
    editing: draft.editing && {
      generation: draft.editing.generation,
      editor: draft.editing.editor,
      startedAt: draft.editing.startedAt.toISOString(),
      lastEditedAt: draft.editing.lastEditedAt?.toISOString() ?? null,
    },
    version: draft.version,
    trashScope: scopeTag(trashScope(draft)),
    publishedRevision: draft.publishedRevision,
    hasUnpublishedChanges: draft.hasUnpublishedChanges,
    hasUnpublishedAgentEdits: draft.hasUnpublishedAgentEdits,
    relationIds: draft.relations.map(({ id }) => id),
    relationsChanged: draft.relationsChanged,
    createdByType: draft.createdByType,
    lastEditedByType: draft.lastEditedByType,
    acceptsComments: draft.acceptsComments,
    secrets,
    updatedAt: draft.updatedAt.toISOString(),
  };
}

// 人数が増えても If-Match の長さが変わらないようにする。
const scopeTag = (scope: string) => createHash('sha256').update(scope).digest('hex');

/** 下書きを調べてから応答の形にする。調べた結果を持たない操作（公開のほか）が使う */
export async function scanDraftOutput(
  deps: Pick<AppDeps, 'secrets'>,
  viewer: Viewer,
  draft: NoteDraft,
): Promise<z.input<typeof noteDraft>> {
  return toDraftOutput(draft, await scanContent(deps.secrets, viewer.userId, draft));
}

export function toConnectedNoteOutput({
  note,
  revision,
}: PublishedNote): z.input<typeof connectedNote> {
  const {
    id,
    number,
    title,
    author,
    visibility,
    status,
    aiGenerated,
    createdByType,
    lastEditedByType,
    updatedAt,
  } = baseSummaryOutput(note);
  return {
    id,
    number,
    title,
    author,
    visibility,
    status,
    aiGenerated,
    createdByType,
    lastEditedByType,
    updatedAt,
    url: notePath(id),
    revision,
  };
}

const toDraftRelationOutput = ({
  relation: { id, kind, condition, source, target: place },
  sourceFound,
  target,
}: DraftRelation): z.input<typeof draftRelation> => ({
  id,
  kind,
  condition,
  note: target && toConnectedNoteOutput(target),
  source: { ...source, found: sourceFound },
  target: target && {
    revision: place.revision,
    heading: place.heading,
    evidence: place.evidence,
    found: target.found,
  },
});

const toHiddenRelationOutput = ({
  relation: { id, kind, condition, source, target },
  sourceFound,
  targetFound,
  ...connected
}: HiddenRelation): z.input<typeof hiddenRelation> => ({
  id,
  kind,
  condition,
  note: toConnectedNoteOutput(connected),
  source: { ...source, found: sourceFound },
  target: { heading: target.heading, evidence: target.evidence, found: targetFound },
});

function toConnectionsOutput({
  source: { note, revision, heading },
  typedRelations,
  relations,
  suggestions,
  truncated,
}: Extract<ListConnectionsResult, { kind: 'found' }>): z.input<typeof noteConnections> {
  return {
    source: { id: note.id, title: note.title, url: notePath(note.id), revision, heading },
    typedRelations: typedRelations.map(
      ({ id, kind, direction, condition, sourceEvidence, targetEvidence, ...connected }) => ({
        id,
        kind,
        direction,
        condition,
        note: toConnectedNoteOutput(connected),
        sourceEvidence,
        targetEvidence,
      }),
    ),
    relations: relations.map(({ direction, scope, evidence, ...connected }) => ({
      kind: 'references',
      direction,
      scope,
      note: toConnectedNoteOutput(connected),
      evidence,
    })),
    suggestions: suggestions.map(({ sharedTags, reasons, ...connected }) => ({
      note: toConnectedNoteOutput(connected),
      sharedTags,
      reasons,
    })),
    truncated,
  };
}

function toTrashedOutput({
  note,
  provisionalTitle,
  opening,
}: TrashListItem): z.input<typeof trashedNote> {
  return {
    id: note.id,
    number: note.number,
    title: note.title,
    provisionalTitle,
    opening,
    visibility: note.visibility,
    readers: note.readers,
    coEditors: note.coEditors,
    publishedRevision: note.publishedRevision,
    trashGeneration: note.trashGeneration,
    deletedAt: note.deletedAt.toISOString(),
    purgeAfter: note.purgeAfter.toISOString(),
    dailyDate: note.dailyDate,
  };
}

/** 一覧（ノートの一覧と自分の下書きの一覧）の nextCursor の中身 */
const listCursor = cursorCodec(z.object({ updatedAt: dateTimeInput, id: z.guid() }));

export function encodeCursor({ updatedAt, id }: NoteCursor): string {
  return listCursor.encode({ updatedAt: updatedAt.toISOString(), id });
}

/** 送られた cursor を一覧の位置に戻す。encodeCursor が作った形でなければ 400 */
export function decodeCursor(cursor: string): NoteCursor {
  const { updatedAt, id } = listCursor.decode(cursor);
  return { updatedAt: new Date(updatedAt), id };
}

/** start から end までの文字を含む行と、その番号 */
function linesOf(markdown: string, { start, end }: EditedBody['changed']) {
  const from = lineAround(markdown, start).start;
  // end は範囲の次の位置なので、改行で終わる範囲では、書き換えていない次の行を指す
  const lines = markdown.slice(from, lineAround(markdown, Math.max(start, end - 1)).end);
  const startLine = markdown.slice(0, from).split('\n').length;
  return { startLine, endLine: startLine + lines.split('\n').length - 1, markdown: lines };
}

/** ノートの手続き */
export function notesRouter(deps: AppDeps) {
  const draftOutput = (viewer: Viewer, draft: NoteDraft) => scanDraftOutput(deps, viewer, draft);
  return {
    list: os.notes.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input }) => {
        const { viewer } = context;
        const [muted, unread, noteIds] = await Promise.all([
          input.muted === 'hide' ? listMuted(deps, viewer) : undefined,
          input.unread === 'only' ? unreadFilter(deps, viewer) : undefined,
          input.scope === 'bookmarks' ? deps.bookmarks.noteIdsOf(viewer.userId) : undefined,
        ]);
        const page = await listNotes(deps, viewer, {
          noteIds,
          publishedOnly: input.state === 'published',
          ownerHandle: input.author,
          tag: input.tag,
          updatedSince: input.updatedSince === undefined ? undefined : new Date(input.updatedSince),
          after: input.cursor === undefined ? undefined : decodeCursor(input.cursor),
          limit: input.limit,
          muted,
          unread,
          excludeAiGenerated: input.aiGenerated === 'hide',
        });
        const toOutput = await summaryOutputs(deps, page.notes);
        return {
          notes: page.notes.map((note) => ({
            ...toOutput(note),
            publishedRevision: note.revision,
          })),
          nextCursor: page.next && encodeCursor(page.next),
        };
      }),
    get: os.notes.get
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        if (input.heading !== undefined && input.format !== 'markdown') {
          throw new ORPCError('BAD_REQUEST', {
            message: 'heading は format が markdown のときだけ使えます',
          });
        }
        const note = await getNote(deps, context.viewer, input.id);
        if (note === null) throw errors.NOT_FOUND();
        const section = input.heading === undefined ? undefined : noteSection(note, input.heading);
        if (section === null) throw errors.HEADING_NOT_FOUND();
        const [state] = await Promise.all([
          readerStateOf(deps, context.viewer, note),
          // 取得できたときだけ記録する。記録するのはトークンでの取得だけ
          recordNoteRead(deps, context.viewer, note, context.entry),
        ]);
        const output = toNoteOutput(note, state, context.viewer, input.format);
        return section === undefined ? output : { ...output, markdown: section };
      }),
    getDraft: os.notes.getDraft
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const draft = await getDraft(deps, context.viewer, input.id);
        if (draft === null) throw errors.NOT_FOUND();
        return {
          ...(await draftOutput(context.viewer, draft)),
          openSuggestions: await countOpenTextSuggestions(deps, context.viewer, input.id),
        };
      }),
    getDraftSections: os.notes.getDraftSections
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await getDraftSections(deps, context.viewer, input.id, input.heading);
        switch (result.kind) {
          case 'found': {
            const { id, title, version } = result.draft;
            return { id, title, version, headings: result.headings, markdown: result.section };
          }
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'heading_not_found':
            throw errors.HEADING_NOT_FOUND();
          case 'too_complex':
            throw errors.HEADINGS_UNAVAILABLE();
        }
      }),
    getDraftRelations: os.notes.getDraftRelations
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await getDraftRelations(deps, context.viewer, input.id);
        switch (result.kind) {
          case 'found': {
            const { id, title, version } = result.draft;
            return {
              id,
              title,
              version,
              relations: result.relations.map(toDraftRelationOutput),
            };
          }
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'too_complex':
            throw errors.HEADINGS_UNAVAILABLE();
        }
      }),
    backlinks: os.notes.backlinks
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const backlinks = await listBacklinks(deps, context.viewer, input.id);
        if (backlinks === null) throw errors.NOT_FOUND();
        const toOutput = await summaryOutputs(
          deps,
          backlinks.map((b) => b.note),
        );
        return {
          notes: backlinks.map((b) => ({
            ...toOutput(b.note),
            revision: b.revision,
            context: b.context,
          })),
        };
      }),
    connections: os.notes.connections
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        // 次に読むノートを選ぶだけで、読んだことにはしない。閲覧の記録（recordNoteRead）は呼ばない
        const result = await listConnections(deps, context.viewer, input);
        switch (result.kind) {
          case 'found':
            return toConnectionsOutput(result);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'heading_not_found':
            throw errors.HEADING_NOT_FOUND();
          case 'revision_changed':
            throw errors.REVISION_CHANGED({ data: { revision: result.revision } });
        }
      }),
    titleCandidates: os.notes.titleCandidates
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input }) => ({
        notes: await titleCandidates(deps, context.viewer, input.titles),
      })),
    linkPreviews: os.notes.linkPreviews
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input }) => {
        // 下見は読んだことにしない。閲覧の記録（recordNoteRead）は呼ばない
        const previews = await previewLinks(deps, context.viewer, input.ids);
        const toOutput = await summaryOutputs(
          deps,
          previews.map((p) => p.note),
        );
        return {
          notes: previews.map((p) => ({ ...toOutput(p.note), excerpt: p.excerpt })),
        };
      }),
    linkCards: os.notes.linkCards
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const cards = await noteLinkCards(deps, context.viewer, input.id);
        if (cards === null) throw errors.NOT_FOUND();
        return {
          cards: cards.map(({ url, title, description, image }) => ({
            url,
            title,
            description,
            image: image && {
              url: linkCardImageUrl(image.id),
              width: image.width,
              height: image.height,
            },
          })),
        };
      }),
    recordView: os.notes.recordView
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const result = await recordView(deps, context.viewer, input.params.id);
        if (result.kind === 'not_found') throw errors.NOT_FOUND();
      }),
    like: os.notes.like
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await setLike(deps, context.viewer, input.id, true);
        if (result.kind === 'not_found') throw errors.NOT_FOUND();
        return result.likes;
      }),
    unlike: os.notes.unlike
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await setLike(deps, context.viewer, input.id, false);
        if (result.kind === 'not_found') throw errors.NOT_FOUND();
        return result.likes;
      }),
    bookmark: os.notes.bookmark
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await setBookmark(deps, context.viewer, input.id, true, input.bookId);
        if (result === null) throw errors.NOT_FOUND();
        return result;
      }),
    reviewBookmark: os.notes.reviewBookmark
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await reviewBookmark(
          deps,
          context.viewer,
          { noteId: input.id, at: new Date(input.bookmarkedAt) },
          input.revision,
        );
        if (result === null) throw errors.NOT_FOUND();
        return result;
      }),
    unbookmark: os.notes.unbookmark
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await setBookmark(deps, context.viewer, input.id, false);
        if (result === null) throw errors.NOT_FOUND();
        return result;
      }),
    taskMarks: os.notes.taskMarks
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const marks = await getTaskMarks(deps, context.viewer, input.id);
        if (marks === null) throw errors.NOT_FOUND();
        return marks;
      }),
    changeTaskMarks: os.notes.changeTaskMarks
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input: { id, ...change }, errors }) => {
        const marks = await changeTaskMarks(deps, context.viewer, id, change);
        if (marks === null) throw errors.NOT_FOUND();
        return marks;
      }),
    mute: os.notes.mute
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await muteNote(deps, context.viewer, input.id, true);
        if (result === 'not_found') throw errors.NOT_FOUND();
        if (result === 'not_allowed') throw errors.CANNOT_MUTE();
        return result;
      }),
    unmute: os.notes.unmute
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await muteNote(deps, context.viewer, input.id, false);
        // やめるときは、読めないノートのほかに断る理由はない
        if (typeof result === 'string') throw errors.NOT_FOUND();
        return result;
      }),
    pin: os.notes.pin
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await setPin(deps, context.viewer, input.id, true);
        if (result === null) throw errors.NOT_FOUND();
        return result;
      }),
    unpin: os.notes.unpin
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await setPin(deps, context.viewer, input.id, false);
        if (result === null) throw errors.NOT_FOUND();
        return result;
      }),
    listHiddenRelations: os.notes.listHiddenRelations
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const hidden = await listHiddenRelations(deps, context.viewer, input.id);
        if (hidden === null) throw errors.NOT_FOUND();
        return { relations: hidden.map(toHiddenRelationOutput) };
      }),
    hideRelation: os.notes.hideRelation
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await hideRelation(deps, context.viewer, input.id, input.relationId, true);
        if (result === null) throw errors.NOT_FOUND();
        return result;
      }),
    showRelation: os.notes.showRelation
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await hideRelation(deps, context.viewer, input.id, input.relationId, false);
        if (result === null) throw errors.NOT_FOUND();
        return result;
      }),
    changeStatus: os.notes.changeStatus
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const { id, ...change } = input;
        const result = await setNoteStatus(deps, context.viewer, id, change);
        if (result.kind === 'not_found') throw errors.NOT_FOUND();
        if (result.kind === 'successor_replaced' || result.kind === 'successor_republished')
          throw errors.SUCCESSOR_CHANGED({
            data: {
              reason: result.kind === 'successor_replaced' ? 'link' : 'revision',
            },
          });
        if (result.kind === 'successor_cycle') throw errors.SUCCESSOR_CYCLE();
        if (result.kind !== 'changed') throw errors.SUCCESSOR_UNAVAILABLE();
        return { status: result.status, successor: result.successor };
      }),
    getPublicHtml: os.notes.getPublicHtml
      .use(webReader(deps))
      .handler(async ({ input, errors }) => {
        const note = await getPublicNote(deps, input.id);
        if (note === null) throw errors.NOT_FOUND();
        return { id: note.id, revision: note.revision, html: note.renderedHtml };
      }),
    create: os.notes.create
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const { title, tags, emoji, aiGenerated, markdown, visibility, dailyDate, sourceId } =
          input.body;
        const result = await createNote(
          deps,
          context.viewer,
          { title, tags, emoji, aiGenerated, body: markdown, visibility, dailyDate, sourceId },
          idempotencyOf(input.headers['idempotency-key'], [
            title,
            markdown,
            visibility,
            tags,
            emoji,
            // 省いた要求の指紋は変えない。印ができる前に作ったノートの送り直しと比べられるようにする
            ...(aiGenerated === undefined ? [] : [aiGenerated]),
            ...(dailyDate === undefined ? [] : [dailyDate]),
            ...(sourceId === undefined ? [] : [sourceId]),
          ]),
        );
        if (result.kind === 'key_reused') throw errors.IDEMPOTENCY_KEY_REUSED();
        if (result.kind === 'trashed') throw errors.NOTE_TRASHED({ data: { id: result.id } });
        if (result.kind === 'changed') {
          throw errors.CONFLICT({
            data: { current: await draftOutput(context.viewer, result.current) },
          });
        }
        return draftOutput(context.viewer, result.draft);
      }),
    duplicate: os.notes.duplicate
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const { id } = input.params;
        const result = await duplicateNote(
          deps,
          context.viewer,
          id,
          // 同じ key を、ノートの作成やほかのノートの複製に使い回したら見分けられるようにする
          idempotencyOf(input.headers['idempotency-key'], ['duplicate', id]),
        );
        if (result.kind === 'not_found') throw errors.NOT_FOUND();
        if (result.kind === 'forbidden') throw errors.FORBIDDEN();
        if (result.kind === 'key_reused') throw errors.IDEMPOTENCY_KEY_REUSED();
        if (result.kind === 'trashed') throw errors.NOTE_TRASHED({ data: { id: result.id } });
        return draftOutput(context.viewer, result.draft);
      }),
    update: os.notes.update
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const expectedVersion = input.headers['if-match'];
        if (expectedVersion === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await updateNote(deps, context.viewer, input.params.id, expectedVersion, {
          title: input.body.title,
          tags: input.body.tags,
          emoji: input.body.emoji,
          aiGenerated: input.body.aiGenerated,
          body: input.body.markdown,
        });
        switch (result.kind) {
          case 'updated':
            return draftOutput(context.viewer, result.draft);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'conflict':
            throw errors.CONFLICT({
              data: { current: await draftOutput(context.viewer, result.current) },
            });
          case 'being_edited':
            throw errors.NOTE_BEING_EDITED({
              data: { current: await draftOutput(context.viewer, result.current) },
            });
        }
      }),
    editDraft: os.notes.editDraft
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const expectedVersion = input.headers['if-match'];
        if (expectedVersion === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await editDraft(
          deps,
          context.viewer,
          input.params.id,
          expectedVersion,
          // どちらかがあることは契約で確かめる
          input.body as DraftEdit,
        );
        switch (result.kind) {
          case 'updated': {
            const { markdown, ...draft } = await draftOutput(context.viewer, result.draft);
            return { ...draft, changed: linesOf(markdown, result.changed) };
          }
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'conflict':
            throw errors.CONFLICT({
              data: { current: await draftOutput(context.viewer, result.current) },
            });
          case 'being_edited':
            throw errors.NOTE_BEING_EDITED({
              data: { current: await draftOutput(context.viewer, result.current) },
            });
          case 'heading_not_found':
            throw errors.HEADING_NOT_FOUND();
          case 'too_complex':
            throw errors.HEADINGS_UNAVAILABLE();
          case 'body_too_large':
            throw errors.BODY_TOO_LARGE();
          case 'text_not_found':
            throw errors.TEXT_NOT_FOUND();
          case 'text_not_unique':
            throw errors.TEXT_NOT_UNIQUE();
        }
      }),
    changeDraftRelations: os.notes.changeDraftRelations
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const expectedVersion = input.headers['if-match'];
        if (expectedVersion === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await changeRelations(
          deps,
          context.viewer,
          input.params.id,
          expectedVersion,
          input.body,
        );
        switch (result.kind) {
          case 'updated': {
            const { markdown: _, ...draft } = await draftOutput(context.viewer, result.draft);
            return { ...draft, relations: result.relations.map(toDraftRelationOutput) };
          }
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'conflict':
            throw errors.CONFLICT({
              data: { current: await draftOutput(context.viewer, result.current) },
            });
          case 'being_edited':
            throw errors.NOTE_BEING_EDITED({
              data: { current: await draftOutput(context.viewer, result.current) },
            });
          case 'too_complex':
            throw errors.HEADINGS_UNAVAILABLE();
          case 'refused':
            throw errors.RELATIONS_REFUSED({ data: { problems: result.problems } });
          case 'too_many':
            throw errors.TOO_MANY_RELATIONS();
        }
      }),
    publish: os.notes.publish
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const expectedVersion = input.headers['if-match'];
        if (expectedVersion === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await publishNote(
          deps,
          context.viewer,
          input.params.id,
          expectedVersion,
          input.body,
        );
        switch (result.kind) {
          case 'published':
          case 'unchanged':
            return toDraftOutput(result.draft, result.secrets);
          case 'successor_replaced':
            throw errors.SUCCESSOR_CHANGED({ data: { reason: 'link' } });
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'conflict':
            throw errors.CONFLICT({
              data: { current: toDraftOutput(result.current, result.secrets) },
            });
          case 'being_edited':
            throw errors.NOTE_BEING_EDITED({
              data: { current: toDraftOutput(result.current, result.secrets) },
            });
          case 'target_changed':
            throw errors.PUBLISH_TARGET_CHANGED({
              data: { current: toDraftOutput(result.current, result.secrets) },
            });
          case 'secrets_found':
            throw errors.SECRETS_FOUND({ data: { secrets: result.secrets } });
          case 'secrets_refused':
            throw errors.SECRETS_REFUSED({ data: { secrets: result.secrets } });
          case 'too_complex':
            throw errors.BODY_TOO_COMPLEX();
          case 'user_not_found':
            throw errors.READERS_NOT_FOUND({ data: { handles: result.handles } });
        }
      }),
    changeVisibility: os.notes.changeVisibility
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await changeVisibility(deps, context.viewer, input.id, input, input);
        switch (result.kind) {
          case 'updated':
            return draftOutput(context.viewer, result.draft);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'user_not_found':
            throw errors.READERS_NOT_FOUND({ data: { handles: result.handles } });
          case 'comments_changed':
            throw errors.COMMENTS_CHANGED();
          case 'secrets_found':
            throw errors.SECRETS_FOUND({ data: { secrets: result.secrets } });
          case 'secrets_refused':
            throw errors.SECRETS_REFUSED({ data: { secrets: result.secrets } });
          case 'target_changed':
            throw errors.PUBLISH_TARGET_CHANGED({
              data: { current: await draftOutput(context.viewer, result.current) },
            });
        }
      }),
    addReader: os.notes.addReader
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await addReader(deps, context.viewer, input.id, input.handle, {
          publishedRevision: input.publishedRevision,
          confirmSecrets: input.confirmSecrets,
        });
        switch (result.kind) {
          case 'updated':
            return draftOutput(context.viewer, result.draft);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'user_not_found':
            throw errors.USER_NOT_FOUND();
          case 'secrets_found':
            throw errors.SECRETS_FOUND({ data: { secrets: result.secrets } });
          case 'secrets_refused':
            throw errors.SECRETS_REFUSED({ data: { secrets: result.secrets } });
          case 'target_changed':
            throw errors.PUBLISH_TARGET_CHANGED({
              data: { current: await draftOutput(context.viewer, result.current) },
            });
        }
      }),
    removeReader: os.notes.removeReader
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await removeReader(deps, context.viewer, input.id, input.handle);
        switch (result.kind) {
          case 'updated':
            return draftOutput(context.viewer, result.draft);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
        }
      }),
    addCoEditor: os.notes.addCoEditor
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await addCoEditor(
          deps,
          context.viewer,
          input.params.id,
          input.params.handle,
        );
        switch (result.kind) {
          case 'updated':
            return draftOutput(context.viewer, result.draft);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'user_not_found':
            throw errors.USER_NOT_FOUND();
          case 'target_changed':
            throw errors.NOTE_PRIVATE({
              data: { current: await draftOutput(context.viewer, result.current) },
            });
        }
      }),
    removeCoEditor: os.notes.removeCoEditor
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await removeCoEditor(deps, context.viewer, input.id, input.handle);
        switch (result.kind) {
          case 'updated':
            return draftOutput(context.viewer, result.draft);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
        }
      }),
    takeOver: os.notes.takeOver
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const result = await takeOverEditing(
          deps,
          context.viewer,
          input.params.id,
          input.body.sessionGeneration,
        );
        switch (result.kind) {
          case 'conflict':
            throw errors.CONFLICT({
              data: { current: await draftOutput(context.viewer, result.current) },
            });
          case 'taken_over':
            return draftOutput(context.viewer, result.draft);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
        }
      }),
    changeAcceptsComments: os.notes.changeAcceptsComments
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await setAcceptsComments(
          deps,
          context.viewer,
          input.id,
          input.acceptsComments,
        );
        if (result === null) throw errors.NOT_FOUND();
        return result;
      }),
    trash: os.notes.trash
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const seen = input.headers['if-match'];
        if (!seen) throw errors.PRECONDITION_REQUIRED();
        const result = await trashNote(
          deps,
          context.viewer,
          input.params.id,
          seen,
          (scope) => scopeTag(scope) === seen.trashScope,
        );
        switch (result.kind) {
          case 'conflict':
            throw errors.CONFLICT();
          case 'trashed':
            return;
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
        }
      }),
    restore: os.notes.restore
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await restoreNote(
          deps,
          context.viewer,
          input.params.id,
          input.body.trashGeneration,
          input.body.dailyDate,
        );
        if (result.kind === 'trash_changed') throw errors.CONFLICT();
        if (result.kind === 'daily_conflict') throw errors.DAILY_CONFLICT();
        if (result.kind === 'not_found') throw errors.NOT_FOUND();
        return draftOutput(context.viewer, result.draft);
      }),
    listTrash: os.notes.listTrash
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context }) => {
        return { notes: (await listTrash(deps, context.viewer)).map(toTrashedOutput) };
      }),
    purge: os.notes.purge
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const generation = input.headers['if-match'];
        if (generation === undefined) throw errors.PRECONDITION_REQUIRED();
        const deleted = await purgeNote(deps, context.viewer, input.params.id, generation);
        if (deleted === 'conflict') throw errors.CONFLICT();
        if (!deleted) throw errors.NOT_FOUND();
      }),
  };
}

/** 本文のプレビュー（POST /preview、書く画面の「プレビュー」）。書いている人だけが使うので、書けるトークンを求める */
export function previewRouter(deps: AppDeps) {
  return os.preview
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input, errors }) => {
      const result = await previewMarkdown(deps, context.viewer, input.markdown, {
        idPrefix: input.idPrefix,
        publicLinks: input.publicLinks,
        sourceId: input.sourceId,
      });
      if (result.kind === 'too_complex') throw errors.BODY_TOO_COMPLEX();
      return { html: result.html, mentions: result.mentions };
    });
}
