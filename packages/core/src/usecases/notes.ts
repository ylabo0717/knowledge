import {
  attachmentIdsIn,
  newAttachmentWriters,
  writerLookup,
  writersOf,
} from '../domain/attachment.js';
import {
  type DraftEdit,
  type DraftEditRefusal,
  type EditedBody,
  editBody,
  growsTooLarge,
} from '../domain/draft-edit.js';
import type { DomainEvent } from '../domain/event.js';
import {
  type AuthorCount,
  accessOf,
  authorSearchText,
  authorTypeOf,
  type Backlink,
  BODY_START_LENGTH,
  canManage,
  canRead,
  canReadDraft,
  canWrite,
  isAdminOverride,
  isListedFor,
  isPublic,
  type LinkPreview,
  type Note,
  type NoteDraft,
  type NoteHeading,
  type NoteOwner,
  type NoteStatus,
  type NoteSummary,
  noteSection,
  OPEN_TASKS_MAX,
  type OpenTask,
  openingOf,
  openTasksOf,
  provisionalTitleOf,
  type SessionViewer,
  type StatusChange,
  type SuccessorError,
  TRASH_RETENTION_DAYS,
  type TrashedNote,
  type Viewer,
  type Visibility,
  widensAudience,
} from '../domain/note.js';
import { type NoteRelation, sameRelations } from '../domain/relation.js';
import {
  type DiffLine,
  type DiffStats,
  diffStats,
  feedKindOf,
  lineDiff,
  type NewRevision,
  type OpenSession,
  type Revision,
  type RevisionScope,
  type RevisionSummary,
  type RevisionTrigger,
  sessionCloseReason,
} from '../domain/revision.js';
import { searchEvidence } from '../domain/search.js';
import {
  mergeTagNames,
  type TagCount,
  type TagNameCount,
  tagKey,
  tagKeyText,
  uniqueTagNames,
} from '../domain/tag.js';
import type {
  AttachmentRepository,
  BodyFile,
  Clock,
  Decided,
  DraftCursor,
  DraftListPage,
  DraftState,
  IdempotencyKey,
  IdGenerator,
  MarkdownRenderer,
  MentionTarget,
  NoteAccess,
  NoteAccessDecision,
  NoteCreation,
  NoteCursor,
  NoteForUpdate,
  NoteHistory,
  NoteLink,
  NoteListPage,
  NoteListQuery,
  NotePublishDecision,
  NoteRepository,
  NoteUpdate,
  NoteUpdateDecision,
  OwnNoteCounts,
  RenderOptions,
  RenderResolvers,
  SecretScanner,
  SessionClosing,
  TaskNote,
  TextSearch,
  UserRepository,
} from '../ports/index.js';
import { type ContentScan, isClean, scanContent, scanSharedRevisions } from './content-secrets.js';
import { NOTHING_TO_LINK } from './manual.js';
import { findPeople } from './people.js';
import { withSharedNames } from './tag-names.js';

/** ノートの操作が使う接続口。各操作は必要なものだけを受け取る */
export interface NoteDeps {
  notes: NoteRepository;
  ids: IdGenerator;
  clock: Clock;
  markdown: Pick<MarkdownRenderer, 'render'>;
  secrets: SecretScanner;
  users: Pick<UserRepository, 'findActiveByHandles'>;
  attachments: Pick<AttachmentRepository, 'findUploaded'>;
}

/**
 * 本文の変換（MarkdownRenderer）に渡す、参照の行き先を決める口。内部リンクは linkReader の人（省けば writerId）に読める公開したノートに、
 * @ユーザー名 は有効な人に決める。linkReader が null なら、だれでも読めるノートだけに決める。ファイルの種類と縦横は、writerId の人がアップロードしたものだけを答える
 */
export const resolversFor = (
  deps: Pick<NoteDeps, 'users' | 'attachments'> & { notes: Pick<NoteRepository, 'resolveLinks'> },
  writerId: string,
  linkReader: string | null = writerId,
): RenderResolvers => ({
  requestedBy: writerId,
  links: (refs) => deps.notes.resolveLinks(refs, linkReader),
  mentions: (handles) => deps.users.findActiveByHandles(handles),
  files: (ids) =>
    deps.attachments.findUploaded(ids.map((attachmentId) => ({ attachmentId, writerId }))),
});

export interface NewNoteInput {
  dailyDate?: string;
  title: string;
  /** 付けるタグ。表記は uniqueTagNames でそろえる */
  tags: string[];
  /** 付ける絵文字（絵文字 1 文字は契約で確かめる）。付けなければ null */
  emoji: string | null;
  /** AI 生成の印。省けば付けない */
  aiGenerated?: boolean;
  body: string;
  visibility: Visibility;
  /** 本文のもとにした、編集中のノート（「別の下書きに残す」）。編集できるノートなら、書いた人の記録を引き継ぐ */
  sourceId?: string;
}

/** 版を作る。追加・削除文字数は、版を作る直前の本文 before と比べる */
function newRevision(
  revision: Omit<NewRevision, 'charsAdded' | 'charsRemoved'>,
  content: { before: string; body: string },
): NewRevision {
  const { added, removed } = diffStats(content.before, content.body);
  return { ...revision, charsAdded: added, charsRemoved: removed };
}

/** 下書きに書き、版に写す内容 */
type NoteContent = Pick<
  NoteDraft,
  'title' | 'tags' | 'emoji' | 'aiGenerated' | 'body' | 'relations'
>;
/** 何も書いていないノートの内容 */
export const EMPTY_CONTENT: NoteContent = {
  title: '',
  tags: [],
  emoji: null,
  aiGenerated: false,
  body: '',
  relations: [],
};

/** 題・タグ・絵文字・AI 生成の印・本文・関係がすべて同じか。タグと関係は付けた順も比べる */
export const sameContent = (a: NoteContent, b: NoteContent): boolean =>
  a.title === b.title &&
  a.body === b.body &&
  a.emoji === b.emoji &&
  a.aiGenerated === b.aiGenerated &&
  a.tags.length === b.tags.length &&
  a.tags.every((tag, i) => tag === b.tags[i]) &&
  sameRelations(a.relations, b.relations);

/**
 * 下書きに、公開中の版と違う内容があるか。公開したことがあれば題・タグ・絵文字・AI 生成の印・本文・関係で比べる。
 * まだ公開していなければ、書いたもの（セッションか版）があるか。findDraft の hasUnpublishedChanges も同じ決まり
 */
const hasUnpublishedChanges = (n: NoteForUpdate): boolean =>
  n.publishedRevision === null
    ? n.session !== null || n.latestRevision !== null
    : !sameContent(n, n.publishedRevision);

/**
 * body の版をほかの人に見せるときの、1 つ前に見せた版（なければ空の本文）から足した・消した文字数
 */
const shareOf = (current: NoteForUpdate, body: string): DiffStats =>
  diffStats(current.sharedRevision?.body ?? '', body);

/** 版をほかの人に見せる（share が null でない）書き込みで、見せるのが初めてなら、そのイベント */
const firstShared = (
  noteId: string,
  current: NoteForUpdate,
  share: DiffStats | null,
): DomainEvent[] =>
  share !== null && current.sharedRevision === null ? [{ type: 'note.first_shared', noteId }] : [];

const visibilityChanged = (noteId: string): DomainEvent => ({
  type: 'note.visibility_changed',
  noteId,
});

const revisionCreated = (noteId: string, revision: NewRevision): DomainEvent => ({
  type: 'note.revision_created',
  noteId,
  revisionId: revision.id,
});

/**
 * ノートの作成の結果。created の draft は、この作成（送り直しなら先の作成）で確定した内容の下書き。
 * key_reused は、同じ人が同じ Idempotency-Key を中身の違う作成ですでに使っていたこと。
 * trashed は、送り直しで、先に作ったノートがゴミ箱にあったこと。
 * changed は、送り直しで、先に作ったノートの下書きが作ったあとに書き換わっていたことで、current はいまの下書き
 */
export type CreateNoteResult =
  | { kind: 'created'; draft: NoteDraft }
  | { kind: 'key_reused' }
  | { kind: 'trashed'; id: string }
  | { kind: 'changed'; current: NoteDraft };

/**
 * ノートを作る（POST /notes）。持ち主は作った人で、トークン経由なら AI が書いたものとする。
 * 作った時点の版とセッションの扱いは NoteHistory のとおり。作ったノートは下書きで、「公開する」までは本人にしか見えない。
 * idempotency の key で同じ人がすでにノートを作っていれば、新しく作らない。中身の指紋が違えば key_reused を返す。
 * 同じでも、そのノートがゴミ箱にあれば、戻すまで読むことも公開することもできないので trashed を返す。
 * なければ、そのノートのいまの下書きの題・タグ・絵文字・AI 生成の印・本文・関係が送った中身のままのときだけ created で返し、作ったあとに書き換わって
 * いれば changed を返す。書き換わった下書きを作成の結果として返すと、受け取った側は確かめていない内容をそのバージョン番号で
 * 公開できてしまう
 */
export async function createNote(
  deps: Pick<NoteDeps, 'notes' | 'ids' | 'clock'>,
  viewer: Viewer,
  input: NewNoteInput,
  idempotency: IdempotencyKey | null,
): Promise<CreateNoteResult> {
  const id = deps.ids.newId();
  const at = deps.clock.now();
  const authorType = authorTypeOf(viewer);
  const content: NoteContent = {
    title: input.title,
    tags: uniqueTagNames(input.tags),
    emoji: input.emoji,
    aiGenerated: input.aiGenerated ?? false,
    body: input.body,
    relations: [],
  };

  let history: NoteHistory;
  if (sameContent(content, EMPTY_CONTENT)) {
    history = { kind: 'empty' };
  } else if (viewer.kind === 'session') {
    history = { kind: 'session' };
  } else {
    const revision = newRevision(
      {
        id: deps.ids.newId(),
        number: 1,
        authorId: viewer.userId,
        authorType,
        tokenId: viewer.tokenId,
        startedAt: at,
        endedAt: at,
        trigger: 'agent',
        agentRevision: 1,
      },
      { before: '', body: input.body },
    );
    history = { kind: 'revision', revision };
  }

  // もとのノートが消えたか編集できなくなっていても断らない。手元にしかない本文を残すほうが大事
  const { sourceId } = input;
  const source = sourceId === undefined ? null : await getDraft(deps, viewer, sourceId);
  const writers = source
    ? await inheritedWriters(deps.notes, viewer, source, input.body)
    : {
        attachmentWriters: newAttachmentWriters('', input.body, viewer.userId),
        inheritedWriterIds: sourceId === undefined ? [] : [UNKNOWN_WRITER_ID],
      };
  const created = await deps.notes.create({
    id,
    ownerId: viewer.userId,
    authorType,
    ...content,
    visibility: input.visibility,
    dailyDate: input.dailyDate,
    at,
    history,
    events: history.kind === 'revision' ? [revisionCreated(id, history.revision)] : [],
    idempotency,
    readerIds: [],
    ...writers,
  });
  if (created.kind === 'created') return { kind: 'created', draft: created.draft };
  if (created.kind === 'daily_exists') return { kind: 'changed', current: created.draft };
  if (created.fingerprint !== idempotency?.fingerprint) return { kind: 'key_reused' };
  const { draft } = created;
  if (created.trashed) return { kind: 'trashed', id: draft.id };
  return sameContent(draft, content)
    ? { kind: 'created', draft }
    : { kind: 'changed', current: draft };
}

export type DuplicateNoteResult =
  | { kind: 'created'; draft: NoteDraft }
  | { kind: 'key_reused' }
  | { kind: 'trashed'; id: string }
  | Denied;

/**
 * 自分のノートの下書きと同じ内容（タイトル・タグ・絵文字・AI 生成の印・本文・公開範囲・読める人）で、新しい下書きを作る
 * （POST /notes/{id}/duplicate）。公開していない AI の編集があることも引き継ぐ。もとの公開状態・反応・コメント・版・関係・共同編集者は引き継がない。できるのは持ち主だけ。
 * 画面のログインからだけなので、作ったのは人とする。
 * 同じ key の送り直しには、もとか複製をあとで書き換えていても、先に作った複製を返す（作るのは 1 つで、本人がその複製を開く）
 */
export async function duplicateNote(
  deps: Pick<NoteDeps, 'notes' | 'ids' | 'clock'>,
  viewer: Viewer,
  sourceId: string,
  idempotency: IdempotencyKey | null,
): Promise<DuplicateNoteResult> {
  const source = await deps.notes.findDraft(sourceId);
  if (source === null) return { kind: 'not_found' };
  const access = lockedAccess(source);
  if (!canManage(access, viewer)) return denied(access, viewer);

  const content: NoteContent = {
    title: source.title,
    tags: source.tags,
    emoji: source.emoji,
    aiGenerated: source.aiGenerated,
    body: source.body,
    relations: [],
  };
  const id = deps.ids.newId();
  const at = deps.clock.now();
  let history: NoteHistory = {
    kind: sameContent(content, EMPTY_CONTENT) ? 'empty' : 'session',
  };
  if (source.hasUnpublishedAgentEdits) {
    // AI が書いた内容を、確かめないまま公開しないよう、複製でも公開の確認で知らせる。印は版が持つので、初めから版 1 を作る
    const revision = newRevision(
      {
        id: deps.ids.newId(),
        number: 1,
        authorId: viewer.userId,
        authorType: 'human',
        tokenId: null,
        startedAt: at,
        endedAt: at,
        trigger: 'leave',
        agentRevision: 1,
      },
      { before: '', body: content.body },
    );
    history = { kind: 'revision', revision };
  }
  const result = await deps.notes.create({
    id,
    ownerId: viewer.userId,
    authorType: 'human',
    ...content,
    visibility: source.visibility,
    at,
    history,
    events: history.kind === 'revision' ? [revisionCreated(id, history.revision)] : [],
    idempotency,
    readerIds: access.readerIds,
    ...(await inheritedWriters(deps.notes, viewer, source, source.body)),
  });
  if (result.kind === 'exists') {
    if (result.fingerprint !== idempotency?.fingerprint) return { kind: 'key_reused' };
    if (result.trashed) return { kind: 'trashed', id: result.draft.id };
  }
  return { kind: 'created', draft: result.draft };
}

/**
 * ノートを読む（GET /notes/{id}）。返すのは公開中の版の内容で、まだ公開していなければ本人にも null。
 * 返すのは公開ノートか本人のノートだけで、それ以外は見つからないときと同じく null。ゴミ箱のノートは、戻すまで本人にも null。
 * 管理者が他人の非公開ノートを読むのは、監査ログに残す別の入口（POST /admin/notes/{id}/read）に限り、ここでは返さない。
 */
export async function getNote(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
): Promise<Note | null> {
  const note = await deps.notes.findById(id);
  if (note === null) return null;
  const access = accessOf(note);
  if (!canRead(access, viewer) || isAdminOverride(access, viewer)) return null;
  return note;
}

/**
 * 下書きを読む（GET /notes/{id}/draft）。本人だけで、それ以外は管理者でも見つからないときと同じく null。
 * ゴミ箱のノートの下書きは、戻すまで本人にも null
 */
export async function getDraft(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
): Promise<NoteDraft | null> {
  const draft = await deps.notes.findDraft(id);
  return draft !== null && canReadDraft(draft, viewer) ? draft : null;
}

/**
 * 公開ノートを読む（画面サーバーが、人をまたいで共有するキャッシュに載せる本文を取る）。
 * 読む人を問わない代わりに、公開ノートしか返さない。それ以外は見つからないときと同じく null
 */
export async function getPublicNote(
  deps: Pick<NoteDeps, 'notes'>,
  id: string,
): Promise<Note | null> {
  const note = await deps.notes.findById(id);
  return note !== null && isPublic(accessOf(note)) ? note : null;
}

/**
 * ノートの一覧（GET /notes）。返すのは公開したことのある公開ノートと viewer 本人のノート（非公開、まだ公開していないもの）で、
 * ゴミ箱のノートは含めない。
 * 管理者でも他人の非公開ノートは返さない（isListedFor）。
 * タグの絞り込みは、大文字と小文字などの表記の違いを区別しない（tagKey）
 */
export function listNotes(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  filter: Omit<NoteListQuery, 'readableBy' | 'tag'> & { tag?: string },
): Promise<NoteListPage> {
  return deps.notes.list({
    ...filter,
    tag: filter.tag === undefined ? undefined : tagKey(filter.tag),
    readableBy: viewer.userId,
  });
}

/**
 * タグの一覧と、それぞれが付いたノートの数（GET /tags）。数えるのは一覧（listNotes）に並ぶノートと同じで、
 * 公開ノート・viewer 本人の非公開ノート・viewer が読める人に指定されたノート。ゴミ箱のノートと、管理者でも他人の非公開ノートは数えない。
 * 数えるノートのないタグは返さない。並びはノートの数の多い順、同じなら大文字と小文字を区別しない名前の順（文字コードの順）。
 * 同じタグに違う表記があれば、viewer の一覧に並ぶ公開済みのノートでいちばん多い表記にする（mergeTagNames）。
 * author（ユーザー名）を付けると、その人が書いたノートだけを数える（人のページの「よく書くタグ」）。表記は、author を付けないときと同じにする
 */
export async function listTags(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  author?: string,
): Promise<TagCount[]> {
  const tags = mergeTagNames(await deps.notes.countTags({ readableBy: viewer.userId, author }));
  return sortTagCounts(author === undefined ? tags : await withSharedNames(deps, viewer, tags));
}

/** 数の多い順、同じなら鍵の文字コードの順（見せる表記が変わっても並びを変えない） */
const sortTagCounts = (tags: readonly TagNameCount[]): TagCount[] =>
  tags
    .toSorted((a, b) => b.count - a.count || (tagKeyText(a.key) < tagKeyText(b.key) ? -1 : 1))
    .map(({ name, count }) => ({ name, count }));

/**
 * 書いた人の候補（GET /authors）。表示名かユーザー名に q を含む人（exact なら一致する人）のうち、viewer に並べるノート（一覧と同じ isListedFor。
 * 管理者でも他人の非公開ノートは数えない）を書いた、無効でない人を、そのノートの数の多い順に limit 人まで。
 * q は authorSearchText でそろえてから比べる（foldName でそろえ、先頭の @ を除く）。@ だけなら空
 */
export async function listAuthors(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  query: { q: string; limit: number; exact?: boolean },
): Promise<AuthorCount[]> {
  const text = authorSearchText(query.q);
  // @ だけなら探す文字がない。空の文字はだれにでも含まれるので、尋ねずに空を返す（入力と関係のない人を出さない）
  if (text === '') return [];
  return deps.notes.listAuthors({
    text,
    readableBy: viewer.userId,
    limit: query.limit,
    exact: query.exact ?? false,
  });
}

/**
 * ノートへリンクしているノート（GET /notes/{id}/backlinks）。リンクは公開中の版の本文の内部リンクを公開したときに
 * 解決したもので、リンク先を改題しても残る。返すのは一覧（listNotes）に並ぶノートと同じで、公開ノート・viewer 本人の非公開ノート・viewer が読める人に指定されたノート。
 * ゴミ箱のノートと、管理者でも他人の非公開ノートは返さない。並びは一覧と同じ（公開した日時の新しい順）で、ページ送りはしない。
 * ノート自体を読めなければ、getNote と同じく null（見つからないときと同じ）
 */
export async function listBacklinks(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
): Promise<Backlink[] | null> {
  if ((await getNote(deps, viewer, id)) === null) return null;
  return deps.notes.listBacklinks(id, viewer.userId);
}

export async function titleCandidates(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  titles: string[],
) {
  const matches = await deps.notes.findPublishedByTitles(titles, viewer.userId);
  return matches
    .map(({ note: { id, title, number } }) => ({ id, title, number }))
    .sort((a, b) => a.number - b.number);
}

/**
 * 内部リンクの下見（GET /notes/link-previews）。ids のノートのうち、いま viewer に並べる公開したノート（一覧と同じ isListedFor。
 * 管理者でも他人の非公開ノートは返さない）の公開中の版の見出しと抜粋を、送った順に重複なく返す。読めないノートは含めない。
 * 閲覧としては記録しない（下見はノートを読んだことにしない）
 */
export async function previewLinks(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  ids: string[],
): Promise<LinkPreview[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const found = new Map(
    (await deps.notes.findLinkPreviews(unique, viewer.userId)).map((p) => [p.note.id, p]),
  );
  return unique.flatMap((id) => found.get(id) ?? []);
}

/** 更新で送られた内容。送られなかったものはそのまま。少なくとも 1 つがあることは API の契約で確かめる */
export interface NoteChanges {
  title?: string;
  /** 送ると下書きのタグをこれに置き換える。表記は uniqueTagNames でそろえる */
  tags?: string[];
  /** 送ると下書きの絵文字をこれに置き換える。null で外す */
  emoji?: string | null;
  /** 送ると下書きの AI 生成の印をこれにする */
  aiGenerated?: boolean;
  body?: string;
  /** 下書きの関係をこれに置き換える。確かめたものだけを渡す（changeRelations） */
  relations?: NoteRelation[];
  /** この書き込みで下書きに入れる修正提案の ID（applySuggestion）。もう開いていなければ、何も書かずに conflict になる */
  applies?: string;
}

export type UpdateNoteResult =
  | { kind: 'updated'; draft: NoteDraft }
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  /** ほかの人が編集している。何も書かず、いまの下書き（編集している人は editing）を返す */
  | { kind: 'being_edited'; current: NoteDraft }
  | { kind: 'conflict'; current: NoteDraft };

const idsOf = (people: readonly { id: string }[]) => people.map(({ id }) => id);

type Shown = Pick<
  NoteForUpdate,
  'ownerId' | 'visibility' | 'readers' | 'coEditors' | 'deletedAt'
> & { publishedRevision: unknown };
/** ロックした行から、読めるか・書けるかの判定に使う情報を取り出す */
export const lockedAccess = (current: Shown) => ({
  ownerId: current.ownerId,
  visibility: current.visibility,
  readerIds: idsOf(current.readers),
  coEditorIds: idsOf(current.coEditors),
  deletedAt: current.deletedAt,
  published: current.publishedRevision !== null,
});

type Denied = { kind: 'not_found' } | { kind: 'forbidden' };

/** できない人への答え。ノートか下書きを読める人には forbidden、どちらも読めない人には見つからないときと同じ not_found */
const denied = (access: ReturnType<typeof lockedAccess>, viewer: Viewer): Denied => ({
  kind: canWrite(access, viewer) || isListedFor(access, viewer.userId) ? 'forbidden' : 'not_found',
});

/**
 * ロックした行の内容を viewer が書き換えてよいかの判定。よければ null。書けない人には denied の答えを返す。
 * 書ける人でも、ほかの人の編集セッションが開いている間は being_edited。同時に書かせないのは、自動保存どうしがほとんど食い違い、
 * 自動で混ぜても、日本語の変換中に本文が動くと入力がおかしくなるため。
 * トークンの書き込みは、そのトークンの持ち主が書くものとして同じに扱う。
 * ゴミ箱のノートは本人にも読めないので not_found（戻すまで書き換えられない）
 */
function denyWrite(
  current: NoteForUpdate | null,
  viewer: Viewer,
): Denied | { kind: 'being_edited' } | null {
  if (current === null) return { kind: 'not_found' };
  const access = lockedAccess(current);
  if (!canWrite(access, viewer)) return denied(access, viewer);
  return current.session !== null && current.session.editorId !== viewer.userId
    ? { kind: 'being_edited' }
    : null;
}

/** ロックした行の、公開範囲・共同編集者・ゴミ箱を viewer が変えてよいかの判定。よければ null。だれが編集していても変えられる */
function denyManage(current: NoteForUpdate | null, viewer: Viewer): Denied | null {
  if (current === null) return { kind: 'not_found' };
  const access = lockedAccess(current);
  return canManage(access, viewer) ? null : denied(access, viewer);
}

/**
 * リポジトリが決定と同じトランザクションで読んだ下書き。トランザクションを終えてから読み直すと、ほかの画面の書き込みが
 * 挟まって、決めたときと違う下書きを返してしまう。ノートを渡されて決めたなら、ノートはある
 */
function decidedDraft(id: string, draft: NoteDraft | null): NoteDraft {
  if (draft === null) throw new Error(`更新したノート ${id} の下書きがありません`);
  return draft;
}

/**
 * ノートの下書きを更新する（PATCH /notes/{id}。自動保存もこれ）。公開中の版は変えない。画面のログインからなら人の自動保存、
 * トークン経由なら AI の書き込みとし、版とセッションの扱いは NoteUpdateHistory のとおり。
 * 読めるか、書けるか、バージョン番号が合うかは、リポジトリがロックした行で確かめる。
 * 読めなければ見つからないときと同じく not_found、読めても持ち主でなければ forbidden、
 * バージョン番号が食い違えば最新のノートを添えて conflict を返し、どれも何も書かない。
 */
export async function updateNote(
  deps: Pick<NoteDeps, 'notes' | 'ids' | 'clock'>,
  viewer: Viewer,
  id: string,
  expectedVersion: number,
  changes: Omit<NoteChanges, 'relations' | 'applies'>,
): Promise<UpdateNoteResult> {
  return writeDraft<never>(deps, viewer, id, expectedVersion, () => changes);
}

const isChanges = (value: NoteChanges | string | { kind: string }): value is NoteChanges =>
  typeof value !== 'string' && !('kind' in value);

/**
 * 下書きを書く。書く内容は、書いてよいことと版が合うことを確かめた本文から changesTo が決める。書けない理由（R。文字か、kind のあるもの）なら、何も書かずにそれを返す。
 * conflict なら、版が合わないときと同じくいまの下書きを返す
 */
export async function writeDraft<R extends string | { kind: string }>(
  deps: Pick<NoteDeps, 'notes' | 'ids' | 'clock'>,
  viewer: Viewer,
  id: string,
  expectedVersion: number,
  changesTo: (body: string, visibility: Visibility) => NoteChanges | R | 'conflict',
): Promise<UpdateNoteResult | R> {
  const at = deps.clock.now();
  let refused: R | undefined;

  const decided = await deps.notes.update(id, (current): NoteUpdateDecision => {
    const refusal = denyWrite(current, viewer);
    if (refusal !== null || current === null) return refusal ?? { kind: 'not_found' };
    if (current.version !== expectedVersion) return { kind: 'conflict' };
    const changes = changesTo(current.body, current.visibility);
    if (changes === 'conflict') return { kind: 'conflict' };
    if (!isChanges(changes)) {
      refused = changes;
      return { kind: 'unchanged' };
    }

    const body = changes.body ?? current.body;
    const written = {
      version: current.version + 1,
      title: changes.title ?? current.title,
      tags: changes.tags === undefined ? current.tags : uniqueTagNames(changes.tags),
      emoji: changes.emoji === undefined ? current.emoji : changes.emoji,
      aiGenerated: changes.aiGenerated ?? current.aiGenerated,
      body,
      relations: changes.relations ?? current.relations,
      filesWrittenBy: viewer.userId,
      at,
      ...(changes.applies !== undefined && {
        applies: { suggestionId: changes.applies, by: viewer.userId },
      }),
    };
    if (viewer.kind === 'session') {
      return {
        kind: 'write',
        update: {
          ...written,
          history: {
            kind: 'autosave',
            session: current.session ?? { editorId: viewer.userId, startedAt: at },
          },
          events: [],
        },
      };
    }
    return {
      kind: 'write',
      update: {
        ...written,
        ...standaloneRevisions(deps.ids, current, {
          noteId: id,
          viewer,
          trigger: 'agent',
          body,
          at,
        }),
      },
    };
  });

  const { decision } = decided;
  if (decision.kind === 'not_found' || decision.kind === 'forbidden') return decision;
  const draft = decidedDraft(id, decided.draft);
  if (decision.kind === 'conflict' || decision.kind === 'being_edited') {
    return { kind: decision.kind, current: draft };
  }
  return refused ?? { kind: 'updated', draft };
}

export type DraftSectionsResult =
  | { kind: 'found'; draft: NoteDraft; headings: NoteHeading[]; section: string | null }
  | { kind: 'not_found' }
  | { kind: 'heading_not_found' }
  /** 本文を変換しきれず、見出しを取り出せない（MarkdownRenderer.render が null） */
  | { kind: 'too_complex' };

/**
 * 下書きの見出しと、heading があればその節（GET /notes/{id}/draft/section）。見出しは保存していないので、読むたびに下書きから取り出す。
 * 公開中の版の見出しは、下書きとずれていることがあるので使わない。
 * リンクは見出しの位置とアンカーに関わらないので解決しない
 */
export async function getDraftSections(
  deps: Pick<NoteDeps, 'notes' | 'markdown'>,
  viewer: Viewer,
  id: string,
  heading: string | undefined,
): Promise<DraftSectionsResult> {
  const draft = await getDraft(deps, viewer, id);
  if (draft === null) return { kind: 'not_found' };
  const headings = await headingsOf(deps, viewer, draft.body);
  if (headings === null) return { kind: 'too_complex' };
  if (heading === undefined) return { kind: 'found', draft, headings, section: null };
  const section = noteSection({ body: draft.body, headings }, heading);
  if (section === null) return { kind: 'heading_not_found' };
  return { kind: 'found', draft, headings, section };
}

/** 変換できなければ null。重い変換を続けて頼んだ人がほかの人を待たせないよう、頼んだ人を伝える */
export const headingsOf = async (
  { markdown }: Pick<NoteDeps, 'markdown'>,
  { userId }: Viewer,
  body: string,
): Promise<NoteHeading[] | null> =>
  (await markdown.render(body, { ...NOTHING_TO_LINK, requestedBy: userId }))?.headings ?? null;

export type EditDraftResult =
  | { kind: 'updated'; draft: NoteDraft; changed: EditedBody['changed'] }
  | Exclude<UpdateNoteResult, { kind: 'updated' }>
  | { kind: DraftEditRefusal }
  | { kind: 'body_too_large' }
  | { kind: 'too_complex' };

/**
 * 下書きの一部だけを書き換える（PATCH /notes/{id}/draft/section）。版とセッションの扱い、断り方は updateNote と同じ。
 * 見出しの取り出しは、行をロックする前に済ませる（変換に長くかかることがある）。ロックした行のバージョン番号が同じなら、本文も見出しも同じ
 */
export async function editDraft(
  deps: Pick<NoteDeps, 'notes' | 'ids' | 'clock' | 'markdown'>,
  viewer: Viewer,
  id: string,
  expectedVersion: number,
  edit: DraftEdit,
): Promise<EditDraftResult> {
  let headings: NoteHeading[] | null = [];
  if (edit.heading !== undefined) {
    const seen = await getDraft(deps, viewer, id);
    // 書けないか版が違えば、見出しを使う前に updateNote と同じ理由で断る
    if (seen?.version === expectedVersion) headings = await headingsOf(deps, viewer, seen.body);
  }
  let changed: EditedBody['changed'] = { start: 0, end: 0 };
  const result = await writeDraft<DraftEditRefusal | 'body_too_large' | 'too_complex'>(
    deps,
    viewer,
    id,
    expectedVersion,
    (body) => {
      if (headings === null) return 'too_complex';
      const edited = editBody(body, headings, edit);
      if (typeof edited === 'string') return edited;
      if (growsTooLarge(body, edited.body)) return 'body_too_large';
      changed = edited.changed;
      return { body: edited.body };
    },
  );
  if (typeof result === 'string') return { kind: result };
  return result.kind === 'updated' ? { ...result, changed } : result;
}

/**
 * viewer に見せる版の範囲と、公開中の版の番号。published は、指定された人に見せる公開中の版だけ。前の版は、いまは指定していない人や
 * 書いた本人だけに向けたものかもしれないので見せない
 */
type RevisionAccess =
  | { scope: RevisionScope; publishedRevision: number | null }
  | { scope: 'published'; publishedRevision: number };

/**
 * viewer がノートの版をどこまで読めるか。下書きを読める本人（getDraft）は、作業途中の版も含めてすべて読める。
 * ほかの人は、ノートを読めるとき（getNote）だけ、公開ノートならほかの人に見せた版を、指定した人だけのノートなら公開中の版だけを読める。
 * 管理者も同じで、他人の非公開ノートはここでは読めない。
 * どちらでもなければ（ないノート、ゴミ箱のノート、まだ公開していない他人のノート、他人の非公開ノート）null
 */
async function revisionAccess(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
): Promise<RevisionAccess | null> {
  const draft = await getDraft(deps, viewer, id);
  if (draft !== null) return { publishedRevision: draft.publishedRevision, scope: 'all' };
  const note = await getNote(deps, viewer, id);
  if (note === null) return null;
  const scope = note.visibility === 'public' ? 'shared' : 'published';
  return { publishedRevision: note.revision, scope };
}

/** access の範囲の、番号が number の版。範囲の外の版は、ないときと同じく null */
async function revisionIn(
  notes: NoteRepository,
  id: string,
  number: number,
  access: RevisionAccess,
  withHtml = false,
): Promise<Revision | null> {
  if (access.scope !== 'published') return notes.findRevision(id, number, access.scope, withHtml);
  if (number !== access.publishedRevision) return null;
  const revision = await notes.findRevision(id, number, 'all', withHtml);
  if (revision === null) return null;
  // 前の版があることも、その長さも明かさないよう、初めて見せる版と同じく空の本文と比べる
  const { added, removed } = diffStats('', revision.body);
  return { ...revision, charsAdded: added, charsRemoved: removed };
}

/** ノートの版の一覧と、公開中の版の番号（まだ公開していなければ null） */
export interface RevisionHistory {
  publishedRevision: number | null;
  revisions: RevisionSummary[];
}

/**
 * ノートの版の一覧（GET /notes/{id}/revisions）。番号の大きい順にすべて返し、ページ送りはしない。
 * 本人にはすべての版を、ほかの人にはほかの人に見せた版だけを、1 つ前に見せた版と比べた文字数で返す。
 * 指定した人だけのノートで指定された人には、公開中の版だけを返す（revisionAccess）。
 * 読めなければ見つからないときと同じく null
 */
export async function listRevisions(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
): Promise<RevisionHistory | null> {
  const access = await revisionAccess(deps, viewer, id);
  if (access === null) return null;
  const { publishedRevision, scope } = access;
  if (scope !== 'published') {
    return { publishedRevision, revisions: await deps.notes.listRevisions(id, scope) };
  }
  const published = await revisionIn(deps.notes, id, publishedRevision, access);
  if (published === null) return { publishedRevision, revisions: [] };
  const {
    tags: _tags,
    emoji: _emoji,
    aiGenerated: _ai,
    body: _body,
    relations: _relations,
    ...summary
  } = published;
  return { publishedRevision, revisions: [summary] };
}

/**
 * 番号が number の版が、viewer が読める、公開したことのある版か（コメントが指す版を確かめるため）。
 * 読める範囲は版の一覧と同じ（revisionAccess）。編集の区切りでできただけの版は、本人でも false
 */
export async function canCitePublishedRevision(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
  number: number,
): Promise<boolean> {
  const access = await revisionAccess(deps, viewer, id);
  if (access === null) return false;
  if (access.scope === 'published') return number === access.publishedRevision;
  return deps.notes.isPublishedRevision(id, number, access.scope);
}

/** 比べる版（base）からその版への、行ごとの差分 */
export interface RevisionDiff {
  base: number;
  /** 比べる版の題 */
  title: string;
  tags: string[];
  lines: DiffLine[];
}

/**
 * 1 つの版の全文（GET /notes/{id}/revisions/{number}）。diffBase に版の番号を渡すと、その版からこの版への行ごとの差分を添える。
 * 読める版の範囲と追加・削除文字数は listRevisions と同じで、範囲の外の版は、ないときと同じく null
 * （ほかの人に、見せていない版の中身もあるかどうかも明かさない）。比べる版がないか範囲の外でも null。閲覧としては記録しない
 */
export async function getRevision(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
  number: number,
  diffBase: number | null,
  withHtml = false,
): Promise<{ revision: Revision; diff: RevisionDiff | null } | null> {
  const access = await revisionAccess(deps, viewer, id);
  if (access === null) return null;
  const revision = await revisionIn(deps.notes, id, number, access, withHtml);
  if (revision === null) return null;
  if (diffBase === null) return { revision, diff: null };
  const base = await revisionIn(deps.notes, id, diffBase, access);
  if (base === null) return null;
  return {
    revision,
    diff: {
      base: base.number,
      title: base.title,
      tags: base.tags,
      lines: lineDiff(base.body, revision.body),
    },
  };
}

export type RestoreRevisionResult =
  | { kind: 'conflict'; current: NoteDraft }
  | { kind: 'restored'; draft: NoteDraft }
  | { kind: 'unchanged'; draft: NoteDraft }
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  /** ほかの人が編集している。何も書かず、いまの下書きを返す */
  | { kind: 'being_edited'; current: NoteDraft };

/**
 * 過去の版に戻す（POST /notes/{id}/revisions/{number}/restore）。版の題・タグ・絵文字・AI 生成の印・本文・関係を下書きに書き、戻した内容を新しい版にする。
 * 人も AI も同じで、トークン経由なら戻した版は AI の版。公開中の版は変えないので、ほかの人に見せるには「公開する」を押す。
 * 編集中の人のセッションがあれば、戻す前の下書きで割り込みの人の版を作って先に閉じるので、上書きする下書きも版に残る。
 * 下書きが確認後に変わっていたら、戻す版と同じ内容でも conflict を返す。上げたバージョン番号で、ほかのタブや AI の次の書き込みは食い違いになる。
 * 下書きの題・タグ・絵文字・AI 生成の印・本文・関係が戻す版と同じなら、何も書かずに unchanged を返す（同じ内容の版を重ねず、草にも数えない）。
 * 読めるか・書けるかの扱いは updateNote と同じで、ない版は not_found
 */
export async function restoreRevision(
  deps: Pick<NoteDeps, 'ids' | 'clock'> & {
    notes: Pick<NoteRepository, 'findRevision' | 'update'>;
  },
  viewer: Viewer,
  id: string,
  number: number,
  expectedVersion: number,
): Promise<RestoreRevisionResult> {
  // 版の内容は作ったあと書き換えないので、行をロックする前に読んでよい。戻せるのは持ち主と共同編集者だけなので、すべての版から探す
  const target = await deps.notes.findRevision(id, number, 'all');
  return overwriteDraft(deps, viewer, id, target, (current) => current.version === expectedVersion);
}

/**
 * 下書きを前の内容 target で書き換えて restore の版にする、restoreRevision の本体。target が null なら not_found。
 * ロックした行が allowed の条件を満たさなければ何も書かずに conflict を返す
 */
export async function overwriteDraft(
  deps: Pick<NoteDeps, 'ids' | 'clock'> & { notes: Pick<NoteRepository, 'update'> },
  viewer: Viewer,
  id: string,
  target: (NoteContent & Pick<Revision, 'agentRevision'>) | null,
  allowed: (current: NoteForUpdate) => boolean,
): Promise<RestoreRevisionResult> {
  const at = deps.clock.now();
  const decided = await deps.notes.update(id, (current): NoteUpdateDecision => {
    const refusal = denyWrite(current, viewer);
    if (refusal !== null || current === null) return refusal ?? { kind: 'not_found' };
    if (target === null) return { kind: 'not_found' };
    if (!allowed(current)) return { kind: 'conflict' };
    if (sameContent(current, target)) return { kind: 'unchanged' };
    return {
      kind: 'write',
      update: {
        version: current.version + 1,
        title: target.title,
        tags: target.tags,
        emoji: target.emoji,
        aiGenerated: target.aiGenerated,
        body: target.body,
        relations: target.relations,
        filesWrittenBy: null,
        at,
        ...standaloneRevisions(deps.ids, current, {
          noteId: id,
          viewer,
          trigger: 'restore',
          agentRevision: target.agentRevision,
          body: target.body,
          at,
        }),
      },
    };
  });

  const { decision } = decided;
  switch (decision.kind) {
    case 'conflict':
    case 'being_edited':
      return { kind: decision.kind, current: decidedDraft(id, decided.draft) };
    case 'unchanged':
      return { kind: 'unchanged', draft: decidedDraft(id, decided.draft) };
    case 'write':
      return { kind: 'restored', draft: decidedDraft(id, decided.draft) };
    default:
      return decision;
  }
}

/**
 * 下書きに書いた人（書いている途中の人も入る）。編集を引き継いだだけで、まだ何も書いていない人は入れない。入れると、複製では
 * その人の記録がずっと残り、持ち主が自分で書いた非公開ノートへのリンクが切れたままになる
 */
async function draftWriters(
  notes: Pick<NoteRepository, 'listWriters'>,
  draft: NoteDraft,
): Promise<string[]> {
  return [
    ...(await notes.listWriters(draft.id)),
    ...(draft.editing?.lastEditedAt ? [draft.editing.editor.id] : []),
  ];
}

/**
 * 誰が書いた本文かを調べられないときの、書いた人の ID。どの利用者の ID でもないので、誰でも読めるノートにだけリンクする。要求の値は使わない。
 * ほかの人の ID を渡されると、その人が読めるノートかどうかがリンクの有無で分かる
 */
const UNKNOWN_WRITER_ID = '00000000-0000-0000-0000-000000000000';

/** viewer が、下書き source をもとにした本文 body でノートを作るときの、書いた人の記録 */
async function inheritedWriters(
  notes: Pick<NoteRepository, 'listWriters' | 'listAttachmentWriters'>,
  viewer: Viewer,
  source: NoteDraft,
  body: string,
): Promise<Pick<NoteCreation, 'attachmentWriters' | 'inheritedWriterIds'>> {
  const ownerId = viewer.userId;
  const [recorded, inheritedWriterIds] = await Promise.all([
    // ファイルを読めるのは、上げた本人が書き入れたノートだけ。作る人だけの記録にすると、共同編集者の入れた画像が、もとのノートを
    // 完全に消したあと読めなくなる。引き継げるのは持ち主だけ。共同編集者が作ったノートに引き継ぐと、持ち主がほかの人に見せていない
    // 画像まで、共同編集者が誰にでも見せられる
    source.ownerId === ownerId ? notes.listAttachmentWriters(source.id) : [],
    draftWriters(notes, source),
  ]);
  // 保存するときと同じく、もとの下書きにいまないファイルは、作る人が書き入れたものとしても記録する
  const isRecorded = writerLookup(recorded);
  const added = newAttachmentWriters(source.body, body, ownerId).filter((w) => !isRecorded(w));
  return {
    attachmentWriters: writersOf(
      { ownerId, writers: [...recorded, ...added] },
      attachmentIdsIn(body),
    ),
    // 公開するときも、内部リンクは、もとの本文に書いた人の全員に読めるノートだけにする。引き継がないと、共同編集者が書いた
    // `#番号` や `[[題]]` から、持ち主だけが読めるノートがあることが分かる
    inheritedWriterIds,
  };
}

type DraftLinks = Pick<NoteRepository, 'findById' | 'resolveLinks' | 'listWriters'>;

function draftLinks(
  notes: DraftLinks,
  viewer: Viewer,
  draft: NoteDraft,
): Pick<RenderResolvers, 'links' | 'previous'> {
  return {
    previous: async () => {
      if (draft.publishedRevision === null) return null;
      const note = await notes.findById(draft.id);
      return note && canWrite(accessOf(note), viewer) ? note : null;
    },
    links: async (refs) =>
      notes.resolveLinks(refs, viewer.userId, await draftWriters(notes, draft)),
  };
}

/**
 * 下書きを、ほかの人に見せる HTML に変換するときの、参照の行き先を決める口（公開と、人に見せる原稿）。
 * 内部リンクは、見せる人と、版を書いた人の全員に読めるノートから探す。見せる人だけで決めると、ほかの人が下書きに書いたリンクから、
 * 見せる人の非公開ノートがあるかと ID が分かってしまう。
 * ファイルの種類と縦横は、見せる人がアップロードしていなくても、ほかの人に見せるもの（shownFiles）なら答える
 */
export const draftResolvers = (
  deps: Pick<NoteDeps, 'users' | 'attachments'> & {
    notes: DraftLinks & Pick<NoteRepository, 'listAttachmentWriters'>;
  },
  viewer: Viewer,
  draft: NoteDraft,
): RenderResolvers => ({
  ...resolversFor(deps, viewer.userId),
  ...draftLinks(deps.notes, viewer, draft),
  files: (ids) => shownFiles(deps, draft, ids),
});

/** 下書きが使うファイル ids のうち、ほかの人に見せてよいもの。アップロードした人が自分で書き入れたもの（writersOf）だけ */
export async function shownFiles(
  deps: Pick<NoteDeps, 'attachments'> & { notes: Pick<NoteRepository, 'listAttachmentWriters'> },
  { id, ownerId }: Pick<NoteDraft, 'id' | 'ownerId'>,
  ids: string[],
): Promise<BodyFile[]> {
  const writers = await deps.notes.listAttachmentWriters(id);
  return deps.attachments.findUploaded(writersOf({ ownerId, writers }, ids));
}

export type PreviewMarkdownResult =
  /** mentions は本文で呼んだ人（呼んだ順、1 人 1 回）。いつも読める持ち主（編集できるノートの sourceId を使わないときは見る人）は入れない */
  | { kind: 'rendered'; html: string; mentions: NoteOwner[] }
  /** 本文を変換しきれなかった（MarkdownRenderer.render が null） */
  | { kind: 'too_complex' };

/**
 * 書いている本文を、公開するときと同じ変換で HTML にする（POST /preview、書く画面の「プレビュー」）。
 * 公開したときの見た目を、公開する前に確かめるためのもの。結果はどこにも保存しない。
 * 内部リンクは、見る人に読める公開したノートに解決する。見る人だけが書いたノートなら、その人が公開したときと同じリンクになる。
 * 編集中の sourceId があれば、公開と同じく前のリンク先を引き継ぎ、書いた全員の閲覧権限を確かめる。
 * publicLinks なら、「このサイトについて」を保存するとき（updateSiteGuide）と同じく、だれでも読めるノートだけに解決する。
 * 呼んだ人も返す。読めない人を呼んでも本人には何も知らせない（notifyMentions）ので、書いている人が公開する前に気づけるようにする
 */
export async function previewMarkdown(
  deps: Pick<NoteDeps, 'notes' | 'markdown' | 'users' | 'attachments'>,
  viewer: Viewer,
  markdown: string,
  {
    publicLinks = false,
    sourceId,
    ...options
  }: RenderOptions & { publicLinks?: boolean; sourceId?: string } = {},
): Promise<PreviewMarkdownResult> {
  const linkReader = publicLinks ? null : viewer.userId;
  let called: MentionTarget[] = [];
  const resolvers: RenderResolvers = {
    ...resolversFor(deps, viewer.userId, linkReader),
    mentions: async (handles) => {
      called = await deps.users.findActiveByHandles(handles);
      return called;
    },
  };
  const draft = sourceId && !publicLinks ? await getDraft(deps, viewer, sourceId) : null;
  const rendered = await deps.markdown.render(
    markdown,
    draft ? { ...resolvers, ...draftLinks(deps.notes, viewer, draft) } : resolvers,
    options,
  );
  if (rendered === null) return { kind: 'too_complex' };
  const ownerId = draft?.ownerId ?? viewer.userId;
  const people = new Map(called.map((user) => [user.userId, user]));
  const mentions = rendered.mentions.flatMap(({ userId }) => {
    const user = userId === ownerId ? undefined : people.get(userId);
    if (!user) return [];
    return [{ id: userId, handle: user.handle, displayName: user.displayName, disabled: false }];
  });
  return { kind: 'rendered', html: rendered.html, mentions };
}

/** 公開するか相手を変える人が確かめた、いまの相手 */
export interface ConfirmedAudience {
  visibility: Visibility;
  /** 読める人として指定していた人のユーザー名（順番は問わない。公開範囲が restricted でなければ空） */
  readers: string[];
  /** 共同編集者のユーザー名（順番は問わない）。非公開にすると外れるので、だれが外れるかを確かめた人が添える。省けば照合しない */
  coEditors?: string[];
}

/**
 * 「公開する」を押した人が確かめた公開先。いまの相手と、比べた公開中の版の番号（まだ公開していなければ null）。
 * 共同編集者のほかは省けない（省けば照合しない公開の道が残る）
 */
export interface PublishTarget extends ConfirmedAudience {
  publishedRevision: number | null;
}

/** 書く前に、ロックして読み直したノートと照合するもの。confirmed を省けば、相手は照合しない */
type ExpectedTarget = Pick<PublishTarget, 'publishedRevision'> & { confirmed?: ConfirmedAudience };

/** これから見せる相手 */
export interface NextAudience {
  visibility: Visibility;
  /** 読める人のユーザー名。いまの一覧ごと、これに替える。省けば、restricted のままなら変えず、restricted にするならだれも指定しない */
  readers?: string[];
}

/** next の readers のうち、いま有効な人。行をロックする前に読む */
const findReaders = (deps: Pick<NoteDeps, 'users'>, next: NextAudience | undefined) =>
  next?.readers === undefined || next.readers.length === 0
    ? Promise.resolve([])
    : deps.users.findActiveByHandles(next.readers);

/**
 * 相手を next に替えるときに書く値。いまと同じなら null。found は findReaders の結果で、そこにも、いま指定している人にもいない人が
 * readers にいれば、その人たちのユーザー名を添えて user_not_found（一部だけを替えると、確かめた相手と違ってしまう）。指定したあとに無効になった人は、そのまま残せる。
 * 持ち主はいつも読めるので、一覧に入れない。restricted でなくすと、指定した人は残さず、非公開にすると、共同編集者も残さない
 * （あとで戻したときに、覚えのない人に見せないため）
 */
function nextAccess(
  current: NoteForUpdate,
  next: NextAudience,
  found: readonly MentionTarget[],
): NoteAccess | { kind: 'user_not_found'; handles: string[] } | null {
  const { visibility } = next;
  const now = new Set(idsOf(current.readers));
  const known = new Map<string, string>([
    ...found.map(({ handle, userId }) => [handle, userId] as const),
    ...current.readers.map(({ handle, id }) => [handle, id] as const),
  ]);
  const chosen = new Set(next.readers === undefined ? now : []);
  const missing = new Set<string>();
  for (const handle of next.readers ?? []) {
    const id = known.get(handle);
    if (id === undefined) missing.add(handle);
    else if (id !== current.ownerId) chosen.add(id);
  }
  if (missing.size > 0) return { kind: 'user_not_found', handles: [...missing] };
  const readerIds = visibility === 'restricted' ? [...chosen] : [];
  if (
    visibility === current.visibility &&
    readerIds.length === now.size &&
    readerIds.every((id) => now.has(id))
  ) {
    return null;
  }
  return {
    visibility,
    readerIds,
    coEditorIds: visibility === 'private' ? [] : idsOf(current.coEditors),
  };
}

/**
 * 押した人が確かめた公開先が、ロックして読み直したノートと食い違うか。公開範囲・比べた公開中の版・指定した人のどれかが違えば食い違い。
 * まだ公開していなくても公開したあとでも同じに照合する
 */
function targetChanged(
  current: NoteForUpdate,
  { publishedRevision, confirmed }: ExpectedTarget,
): boolean {
  return (
    publishedRevisionChanged(current, { publishedRevision }) ||
    (confirmed !== undefined && audienceChanged(current, confirmed))
  );
}

/** 確かめた相手 confirmed が、いまのノートと違うか */
function audienceChanged(current: NoteForUpdate, confirmed: ConfirmedAudience): boolean {
  return (
    confirmed.visibility !== current.visibility ||
    peopleChanged(current.readers, confirmed.readers) ||
    (confirmed.coEditors !== undefined && peopleChanged(current.coEditors, confirmed.coEditors))
  );
}

/** 確かめた人のユーザー名 confirmed が、いまの一覧 people と違うか（順番は問わない） */
function peopleChanged(people: readonly { handle: string }[], confirmed: readonly string[]) {
  const seen = new Set(confirmed);
  return seen.size !== people.length || people.some(({ handle }) => !seen.has(handle));
}

/** 比べた公開中の版（まだ公開していないと見ていたなら null）が、ロックして読み直したノートと違うか */
function publishedRevisionChanged(
  current: NoteForUpdate,
  { publishedRevision }: Pick<PublishTarget, 'publishedRevision'>,
): boolean {
  return publishedRevision !== (current.publishedRevision?.number ?? null);
}

/** 確かめた関係（下書きに付いた順の ID）が、ロックして読み直したノートと違うか。関係は直さず付け替えるので、ID が同じなら中身も同じ */
const relationsReplaced = (
  { relations }: NoteForUpdate,
  confirmed: readonly string[] | undefined,
): boolean =>
  confirmed !== undefined &&
  (confirmed.length !== relations.length || relations.some(({ id }, i) => id !== confirmed[i]));

/** 内部リンクのリンク先のノート ID（重複なし）。同じノートを何度指しても、題と ID の両方で指しても 1 つ */
function linkedNoteIds(links: NoteLink[]): string[] {
  return [...new Set(links.flatMap((l) => (l.targetId === null ? [] : [l.targetId])))];
}

/** 「公開する」の結果。下書きを返すときの secrets は、返す下書きを調べた結果 */
export type PublishNoteResult =
  | { kind: 'successor_replaced' }
  | { kind: 'published'; draft: NoteDraft; secrets: ContentScan }
  | { kind: 'unchanged'; draft: NoteDraft; secrets: ContentScan }
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  | { kind: 'conflict'; current: NoteDraft; secrets: ContentScan }
  /** ほかの人が編集している。何も書かず、いまの下書きを返す */
  | { kind: 'being_edited'; current: NoteDraft; secrets: ContentScan }
  /** 押した人が確かめた公開範囲か、比べた公開中の版か、指定した人が、いまのノートと違った。何も書かず、いまの下書きを返す */
  | { kind: 'target_changed'; current: NoteDraft; secrets: ContentScan }
  | SecretsRefusal
  /** options の audience の readers に、いない人か有効でない人（handles）がいた。何も書かない */
  | { kind: 'user_not_found'; handles: string[] }
  /** 本文を変換しきれず（MarkdownRenderer.render が null）、HTML を作れなかった。人も AI も公開できない */
  | { kind: 'too_complex' };

/**
 * ノートを公開する（POST /notes/{id}/publish、「公開する」）。人も AI も同じ。
 * 編集中のセッションがあれば、いまの下書きで版を作って閉じ、その版を公開中の版にする。なければ最新の版を公開中の版にする。
 * 下書きの題・タグ・絵文字・AI 生成の印・本文・関係が公開中の版と同じ（まだ何も書いていないノートも含む）なら何も書かずに unchanged を返す。
 * 打って消しただけのセッションや、中身の同じ版があっても、公開し直さない。
 * 見ている下書きを公開するために、バージョン番号を照合する。読めるか・書けるか・バージョン番号の扱いは updateNote と同じ。
 * 題・タグ・本文・関係の条件に秘密情報があるか、長すぎて調べきれなければ、人の公開は confirmSecrets を付けるまで止め、AI の公開は断る。
 * 公開と一緒に公開ノートにするなら、以前全員に見せた版もまた読めるようになるので、同じように調べる。
 * 公開する本文はここで HTML に変換する（自動保存では変換しない）。下書きのタグ・絵文字・AI 生成の印も、公開した版のものとしてほかの人に見えるようになる。変換しきれなければ（MarkdownRenderer.render が null）、人も AI も公開できない。
 * 本文の内部リンクは、公開する人と、このノートを書いたことのある人の全員に読める公開したノートの ID に解決し、[[タイトル]] はその ID を HTML に書き込むので、リンク先を改題してもリンクは切れない
 * （解決の決まりは NoteRepository.resolveLinks）。未作成のリンクは保存した HTML に残し、読む画面で読者ごとに候補を確かめる。
 * 解決したリンク先は重複なく、本文で最初に出てくるリンクのまわり（節の見出しと一文）を添えて、バックリンクのために保存する。
 * 本文で呼んだ人（@ユーザー名）も、呼んだ所の一文と一緒に、通知のために保存する。
 * 本文の書き出し（抜粋）も、内部リンクの下見のために公開する版に保存する。
 * フィードに流すかは前に公開した版と比べて決める（公開と一緒に公開ノートにするなら、前にほかの人に見せた版と比べる）。
 * 書いた人がほかの人にノートを見せるのが初めてで、フィードにも流すなら、はじめての投稿としてイベントに載せる。
 * 公開ノートなら、公開する版をほかの人に見せた版にする。非公開ノートと指定した人だけのノートで公開した版は、あとで公開ノートにしたときにまだ公開中なら見せる
 * （changeVisibility）
 * options の visibility・publishedRevision・readers は、押した人が確かめた公開先で、バージョン番号と同じく行をロックして照合する
 * （targetChanged）。食い違えば何も書かずに target_changed を返す。relationIds は、押した人が確かめた下書きの関係で、付けていれば同じに照合する
 * （画面は、内容の同じ保存を自分のものとして続けるので、その間に AI が付けた関係を、バージョン番号だけでは見落とす）。
 * audience を渡せば、公開と同じトランザクションで見せる相手をこれに替える（変えられるのは持ち主だけで、共同編集者は forbidden）。
 * 公開範囲を先に変えてから公開すると、公開だけが止められたときに相手だけが変わって残るため。公開しなければ（unchanged も）相手も変えない。
 * clearOutdated も同じく、公開と一緒に「この情報は古い」の印を外す（持ち主だけ）。付けなければ印は残る。軽い直しで公開しただけで、古いという知らせが消えないように、勝手には外さない
 */
export async function publishNote(
  deps: Pick<NoteDeps, 'ids' | 'clock' | 'markdown' | 'secrets' | 'users' | 'attachments'> & {
    notes: DraftLinks &
      Pick<
        NoteRepository,
        | 'findDraft'
        | 'listAttachmentWriters'
        | 'hasSharedNotes'
        | 'listRevisions'
        | 'findRevision'
        | 'publish'
      >;
  },
  viewer: Viewer,
  id: string,
  expectedVersion: number,
  options: {
    confirmSecrets?: boolean;
    audience?: NextAudience;
    clearOutdated?: boolean;
    expectedSuccessorId?: string | null | undefined;
    relationIds?: readonly string[] | undefined;
  } & PublishTarget,
): Promise<PublishNoteResult> {
  const at = deps.clock.now();
  // HTML を作る変換と秘密情報の検知は、行をロックする前に済ませる。変換できなければ、秘密情報は調べない。ロックした行のバージョン番号が同じなら、本文も同じ
  const seen = await deps.notes.findDraft(id);
  const draft = seen?.version === expectedVersion ? seen : null;
  const rendered =
    draft === null
      ? { html: '', links: [], headings: [], excerpt: '', linkContexts: new Map(), mentions: [] }
      : await deps.markdown.render(draft.body, draftResolvers(deps, viewer, draft));
  const checked = rendered === null ? null : draft;
  const secrets: ContentScan =
    checked === null
      ? { findings: [], complete: true }
      : await scanContent(deps.secrets, viewer.userId, checked);
  const opens = checked !== null && opensByPublish(checked, viewer, options.audience);
  const refusedBySecrets = secretsRefusal(
    viewer,
    opens && needsClean(viewer, options.confirmSecrets)
      ? await scanSharedRevisions(deps, viewer.userId, id, secrets, null)
      : secrets,
    options.confirmSecrets,
  );
  const { audience, clearOutdated = false, publishedRevision: comparedRevision } = options;
  const [sharedBefore, found] = await Promise.all([
    // はじめての投稿になりうるのは、まだ公開していないノートだけ。公開し直すときは調べない
    draft === null || draft.publishedRevision !== null || deps.notes.hasSharedNotes(draft.ownerId),
    findReaders(deps, audience),
  ]);

  const decided = await deps.notes.publish(id, (current, mark): NotePublishDecision => {
    const refusal =
      denyWrite(current, viewer) ??
      (audience === undefined && !clearOutdated ? null : denyManage(current, viewer));
    if (refusal !== null || current === null) return refusal ?? { kind: 'not_found' };
    if (current.version !== expectedVersion || seen?.version !== expectedVersion) {
      return { kind: 'conflict' };
    }
    if (
      targetChanged(current, { publishedRevision: comparedRevision, confirmed: options }) ||
      relationsReplaced(current, options.relationIds)
    ) {
      return { kind: 'target_changed' };
    }
    const { session, latestRevision, publishedRevision } = current;
    if (!hasUnpublishedChanges(current)) return { kind: 'unchanged' };
    if (clearOutdated && mark && mark.successorId !== (options.expectedSuccessorId ?? null))
      return { kind: 'successor_replaced' };
    const access = audience === undefined ? null : nextAccess(current, audience, found);
    if (access !== null && 'kind' in access) return access;
    if (rendered === null) return { kind: 'too_complex' };
    const visibility = access?.visibility ?? current.visibility;
    // この公開と一緒に公開ノートにするなら、公開範囲だけを変えるとき（changeVisibility）と同じく、前にほかの人に見せた版と比べ、間隔は問わない
    const opened = visibility === 'public' && current.visibility !== 'public';
    // 下書きを読んだあとに公開ノートでなくなった。以前の版を調べていないので、公開先から確かめ直してもらう
    if (opened && !opens) return { kind: 'target_changed' };
    if (refusedBySecrets !== null) return { kind: 'secrets' };

    const revision =
      session === null ? null : sessionRevision(deps.ids, current, session, 'publish');
    // 公開する版。セッションを区切った版か、なければ最新の版
    const target = revision ?? latestRevision;
    if (target === null) return { kind: 'unchanged' };
    const feed = feedKindOf({
      previousBody: (opened ? current.sharedRevision : publishedRevision)?.body ?? null,
      body: current.body,
      lastFeedAt: opened ? null : current.lastFeedAt,
      now: at,
    });
    const share = visibility === 'public' ? shareOf(current, current.body) : null;
    return {
      kind: 'publish',
      publication: {
        revision,
        renderedHtml: rendered.html,
        excerpt: rendered.excerpt,
        links: linkedNoteIds(rendered.links).map((targetId) => ({
          targetId,
          context: rendered.linkContexts.get(targetId) ?? null,
        })),
        mentions: rendered.mentions,
        headings: rendered.headings,
        feedWorthy: feed !== null,
        share,
        access,
        clearOutdated,
        at,
        lastFeedAt: feed === null ? current.lastFeedAt : at,
        events: [
          ...createdEvents(id, [revision]),
          {
            type: 'note.published',
            noteId: id,
            revisionId: target.id,
            feed,
            authorType: target.authorType,
            firstPost: feed === 'new' && visibility === 'public' && !sharedBefore,
            shared: visibility === 'public',
            at: at.toISOString(),
          },
          ...(access === null ? [] : [visibilityChanged(id)]),
          ...firstShared(id, current, share),
        ],
      },
    };
  });

  const { decision } = decided;
  switch (decision.kind) {
    case 'secrets':
      if (refusedBySecrets === null) throw new Error(`ノート ${id} を断る秘密情報がありません`);
      return refusedBySecrets;
    case 'not_found':
    case 'forbidden':
    case 'successor_replaced':
    case 'too_complex':
    case 'user_not_found':
      return decision;
  }
  const returned = decidedDraft(id, decided.draft);
  // 競合では、判定で調べたものと違う下書き（ほかの画面が書いたもの）を返すので、調べ直す
  const returnedSecrets =
    checked !== null && sameContent(returned, checked)
      ? secrets
      : await scanContent(deps.secrets, viewer.userId, returned);
  switch (decision.kind) {
    case 'publish':
      return { kind: 'published', draft: returned, secrets: returnedSecrets };
    case 'unchanged':
      return { kind: 'unchanged', draft: returned, secrets: returnedSecrets };
    case 'conflict':
    case 'being_edited':
    case 'target_changed':
      return { kind: decision.kind, current: returned, secrets: returnedSecrets };
  }
}

/** 読める人か共同編集者を外す操作の結果 */
type RemovePersonResult =
  { kind: 'updated'; draft: NoteDraft } | { kind: 'not_found' } | { kind: 'forbidden' };

/** 公開範囲を変えるか、人を足す操作の結果 */
export type ChangeVisibilityResult =
  | RemovePersonResult
  /** 変える人が確かめた公開先が、いまのノートと違った。何も書かず、いまの下書きを返す */
  | { kind: 'target_changed'; current: NoteDraft }
  /** 選んだ人の中に、いない人・無効な人・承認待ちの人（handles）がいた。何も書かない */
  | { kind: 'user_not_found'; handles: string[] };

/** 公開と一緒に、公開ノートへ変えるか。公開範囲を変えられるのは持ち主だけなので、ほかの人が送ったものでは変わらない */
const opensByPublish = (
  { ownerId, visibility }: Pick<NoteDraft, 'ownerId' | 'visibility'>,
  viewer: Viewer,
  audience: NextAudience | undefined,
): boolean =>
  ownerId === viewer.userId && audience?.visibility === 'public' && visibility !== 'public';

/** 操作する前に人に見せる、秘密情報の検査の結果。past は、以前全員に見せた版も調べたか */
export type SecretsToConfirm = ContentScan & { past: boolean };

/** 下書き draft を公開する前に見せる結果。publishNote が止めるときと同じものを調べる */
export async function secretsToPublish(
  deps: Parameters<typeof scanSharedRevisions>[0],
  viewer: Viewer,
  draft: NoteDraft,
  audience: NextAudience | undefined,
): Promise<SecretsToConfirm> {
  const past = opensByPublish(draft, viewer, audience);
  const shown = await scanContent(deps.secrets, viewer.userId, draft);
  const scan = past ? await scanSharedRevisions(deps, viewer.userId, draft.id, shown, null) : shown;
  return { ...scan, past };
}

/** 公開範囲か読める人を next に変える前に見せる結果。変える操作（changeCheckingSecrets）が止めるときと同じものを調べ、読める人が増えなければ調べない */
export async function secretsToWiden(
  deps: Pick<NoteDeps, 'users'> & Parameters<typeof scanPublished>[0],
  viewer: Viewer,
  draft: NoteDraft,
  next: NextAudience,
): Promise<SecretsToConfirm | null> {
  const found = await findReaders(deps, next);
  const readerIds = found.map(({ userId }) => userId);
  if (!widens(draft, { visibility: next.visibility, readerIds })) return null;
  const past = next.visibility === 'public';
  const scan = await scanPublished(deps, viewer.userId, draft.id, draft.publishedRevision, past);
  return { ...scan, past };
}

/**
 * 秘密情報が見つかった（または調べきれなかった）ので断る。何も書かない。
 * secrets_found は人の操作で、本人が確かめて confirmSecrets を付ければ通る。secrets_refused は AI の操作で、確かめられないので通さず、本人に任せる
 */
type SecretsRefusal = { kind: 'secrets_found' | 'secrets_refused'; secrets: ContentScan };

/** 秘密情報があれば止める操作か。本人が確かめたと言えば通すが、AI は確かめられないので、言っても通さない */
const needsClean = (viewer: Viewer, confirmed: boolean | undefined): boolean =>
  viewer.kind === 'token' || !confirmed;

/** 調べた結果 secrets で viewer の操作を断るなら、その結果。confirmed は、人が確かめたか */
function secretsRefusal(
  viewer: Viewer,
  secrets: ContentScan,
  confirmed: boolean | undefined,
): SecretsRefusal | null {
  if (isClean(secrets) || !needsClean(viewer, confirmed)) return null;
  return { kind: viewer.kind === 'token' ? 'secrets_refused' : 'secrets_found', secrets };
}

/** next に替えると、公開中の版を新しく読める人がいるか。共同編集者は、どの公開範囲でももう読める（非公開では残らない） */
function widens(current: Shown, next: Pick<NoteAccess, 'visibility' | 'readerIds'>): boolean {
  const { visibility, readerIds } = next;
  const change = { visibility, readerIds, coEditorIds: idsOf(current.coEditors), trash: null };
  return current.publishedRevision !== null && widensAudience(current, change);
}

/**
 * 公開範囲と読める人をまとめて変える（PUT /notes/{id}/visibility）。人も AI も同じ。本文を変えないので、バージョン番号は照合も上げもしない。
 * 公開中の版はそのままで、誰に見せるかだけが変わる。いまと同じ相手なら何も書かずにいまの下書きを返す。
 * 公開ノートにするとき、公開中の版をまだほかの人に見せていなければ、見せた版にする。
 * 非公開にしても、もう見せた版はそのまま。だれが外れるかは nextAccess。
 * 読めるか・書けるかの扱いは updateNote と同じ（ゴミ箱のノートは本人にも not_found）。
 * expected の publishedRevision は、変える人が比べた公開中の版（省けない）。confirmed は、変える人が確かめたいまの相手（外れる人を
 * 見せて確かめた画面が添える）。行をロックして照合し、食い違えば何も書かずに target_changed を返す。同じ相手を送っても照合する。
 * 公開中の版を新しく読める人がいるなら、公開と同じく、その版（公開ノートにするなら、以前全員に見せた版も）の秘密情報で止める。非公開で公開したときに人が確かめたのは、
 * そのときの相手に見せることだけで、AI が広げれば、だれも確かめずに見せてしまうため
 */
export async function changeVisibility(
  deps: Pick<NoteDeps, 'notes' | 'users' | 'clock' | 'secrets'>,
  viewer: Viewer,
  id: string,
  next: NextAudience,
  expected: ExpectedTarget & { expectedCommentVersion?: string; confirmSecrets?: boolean },
): Promise<ChangeVisibilityResult | SecretsRefusal | { kind: 'comments_changed' }> {
  const at = deps.clock.now();
  const found = await findReaders(deps, next);
  const decided = await changeCheckingSecrets(deps, viewer, id, expected, (current) => {
    const refusal = denyManage(current, viewer);
    if (refusal !== null || current === null) return refusal ?? { kind: 'not_found' };
    if (targetChanged(current, expected)) return { kind: 'target_changed' };
    const access = nextAccess(current, next, found);
    if (access === null) return { kind: 'unchanged' };
    if ('kind' in access) return access;
    const { publishedRevision, sharedRevision } = current;
    // ここで初めてほかの人に見せる版
    const shown =
      access.visibility === 'public' && publishedRevision?.number !== sharedRevision?.number
        ? publishedRevision
        : null;
    const share = shown && shareOf(current, shown.body);
    // 見せる版を、前に見せた版と比べて、公開と同じ文字数の決まりでフィードに流す。
    // 前に流した時刻は、ほかの人に見せていない版のものかもしれないので、間隔は問わない。
    // 間隔を問わないのは、ここで流すときだけ。流さなければ前の時刻を残し、あとの更新はそこから数える
    const kind =
      shown &&
      feedKindOf({
        previousBody: sharedRevision?.body ?? null,
        body: shown.body,
        lastFeedAt: null,
        now: at,
      });
    const feed = shown &&
      kind && {
        revisionId: shown.id,
        kind,
        authorType: shown.authorType,
        at: at.toISOString(),
      };
    return {
      kind: 'write',
      change: {
        ...access,
        ...(expected.expectedCommentVersion !== undefined && {
          expectedCommentVersion: expected.expectedCommentVersion,
        }),
        at,
        trash: null,
        share,
        ...(feed && { lastFeedAt: at }),
        events: [
          { type: 'note.visibility_changed', noteId: id, ...(feed && { feed }) },
          ...firstShared(id, current, share),
        ],
      },
    };
  });
  if ('kind' in decided) return decided;
  if (decided.decision.kind === 'target_changed' && decided.decision.commentsChanged) {
    return { kind: 'comments_changed' };
  }
  return audienceResult(id, decided);
}

/**
 * 公開範囲か読める人を decide のとおりに変える。公開中の版を新しく読める人が増えるなら、書く前にその版の秘密情報を調べ、見つかれば断る。
 * 公開ノートにするなら、以前全員に見せた版も履歴からまた読めるようになるので、一緒に調べる。
 * 調べるのは、書いてよい人が読める人を増やすときだけにする（調べるのは 1 つずつなので、長い本文では、ほかの人の公開を待たせる）。
 * 増えるかは行をロックして初めて決まり、ロックしたまま調べると長く止めるので、いったん書かずに抜けて調べ、もう一度決める。
 * 版の本文は変わらず、decide は expected の公開中の版と違えば断るので、調べた版でないものを見せることはない
 */
async function changeCheckingSecrets(
  deps: Pick<NoteDeps, 'secrets' | 'clock'> & {
    notes: Pick<NoteRepository, 'changeAccess' | 'findRevision' | 'listRevisions'>;
  },
  viewer: Viewer,
  id: string,
  expected: Pick<PublishTarget, 'publishedRevision'> & { confirmSecrets?: boolean },
  decide: (current: NoteForUpdate | null) => PlainAccessDecision,
): Promise<Decided<PlainAccessDecision> | SecretsRefusal> {
  const { publishedRevision, confirmSecrets } = expected;
  let unchecked = needsClean(viewer, confirmSecrets);
  let opens = false;
  for (;;) {
    const { decision, draft } = await deps.notes.changeAccess(id, (current): NoteAccessDecision => {
      const decided = decide(current);
      const stops =
        unchecked &&
        current !== null &&
        decided.kind === 'write' &&
        widens(current, decided.change);
      if (stops) opens = decided.change.visibility === 'public';
      return stops ? { kind: 'secrets' } : decided;
    });
    if (decision.kind !== 'secrets') return { decision, draft };
    const secrets = await scanPublished(deps, viewer.userId, id, publishedRevision, opens);
    const refused = secretsRefusal(viewer, secrets, confirmSecrets);
    if (refused !== null) return refused;
    unchecked = false;
  }
}

/** 秘密情報を調べる前の決定 */
type PlainAccessDecision = Exclude<NoteAccessDecision, { kind: 'secrets' }>;

function audienceResult(
  id: string,
  { decision, draft }: Decided<PlainAccessDecision>,
): ChangeVisibilityResult {
  switch (decision.kind) {
    case 'not_found':
    case 'forbidden':
    case 'user_not_found':
      return decision;
    case 'target_changed':
      return { kind: 'target_changed', current: decidedDraft(id, draft) };
    case 'write':
    case 'unchanged':
      return { kind: 'updated', draft: decidedDraft(id, draft) };
  }
}

/** 公開範囲と、読める人・共同編集者を、いまのまま書く値 */
const keptAccess = (current: NoteForUpdate) => ({
  visibility: current.visibility,
  readerIds: idsOf(current.readers),
  coEditorIds: idsOf(current.coEditors),
});

/** 公開範囲はそのままで、一覧 list の人を userIds に替える決定 */
const replacePeople = (
  id: string,
  current: NoteForUpdate,
  list: PeopleList,
  userIds: string[],
  at: Date,
): NoteAccessDecision & { kind: 'write' } => ({
  kind: 'write',
  change: {
    ...keptAccess(current),
    [list === 'readers' ? 'readerIds' : 'coEditorIds']: userIds,
    at,
    trash: null,
    share: null,
    events: [visibilityChanged(id)],
  },
});

/** 持ち主が指定する人の一覧。読める人か共同編集者 */
type PeopleList = 'readers' | 'coEditors';

/**
 * 一覧 list に、ユーザー名 handle の人を足す決定。changed は、足す前提（公開範囲や公開中の版）が変わっていて target_changed を返すかの判定。
 * 足せるのは有効な人だけで、いない人・無効な人・承認待ちの人は user_not_found。もう足した人と持ち主なら何も書かない
 */
async function addingPerson(
  deps: Pick<NoteDeps, 'users' | 'clock'>,
  viewer: Viewer,
  id: string,
  handle: string,
  list: PeopleList,
  changed: (current: NoteForUpdate) => boolean,
): Promise<(current: NoteForUpdate | null) => PlainAccessDecision> {
  const at = deps.clock.now();
  const [user] = await deps.users.findActiveByHandles([handle]);
  return (current) => {
    const refusal = denyManage(current, viewer);
    if (refusal !== null || current === null) return refusal ?? { kind: 'not_found' };
    if (changed(current)) return { kind: 'target_changed' };
    // 書けないことと前提の食い違いは、いない人を送っても先に知らせる
    if (user === undefined) return { kind: 'user_not_found', handles: [handle] };
    const ids = idsOf(current[list]);
    if (user.userId === current.ownerId || ids.includes(user.userId)) return { kind: 'unchanged' };
    return replacePeople(id, current, list, [...ids, user.userId], at);
  };
}

/** 一覧 list から、ユーザー名 handle の人を外す。いない人なら何も書かない。足したあとに無効になった人も外せる */
async function removePerson(
  deps: Pick<NoteDeps, 'notes' | 'clock'>,
  viewer: Viewer,
  id: string,
  handle: string,
  list: PeopleList,
): Promise<RemovePersonResult> {
  const at = deps.clock.now();
  const { decision, draft } = await deps.notes.changeAccess(id, (current): NoteAccessDecision => {
    const refusal = denyManage(current, viewer);
    if (refusal !== null || current === null) return refusal ?? { kind: 'not_found' };
    const rest = current[list].filter((person) => person.handle !== handle);
    if (rest.length === current[list].length) return { kind: 'unchanged' };
    return replacePeople(id, current, list, idsOf(rest), at);
  });
  if (decision.kind === 'not_found' || decision.kind === 'forbidden') return decision;
  return { kind: 'updated', draft: decidedDraft(id, draft) };
}

/**
 * 指定した人だけのノートに、読める人を足す（PUT /notes/{id}/readers/{handle}）。人も AI も同じ。公開中の版があれば、足した人はすぐに読める。
 * 読める人が増えるので、changeVisibility と同じく比べた公開中の版を照合し、公開範囲が restricted でなくなっていたときも target_changed を返す。
 * 公開中の版の秘密情報で止めるのも同じ。足せるのは有効な人だけで、いない人・無効な人・承認待ちの人は user_not_found。もう足した人と持ち主なら何も書かない
 */
export async function addReader(
  deps: Pick<NoteDeps, 'notes' | 'users' | 'clock' | 'secrets'>,
  viewer: Viewer,
  id: string,
  handle: string,
  expected: Pick<PublishTarget, 'publishedRevision'> & { confirmSecrets?: boolean },
): Promise<ChangeVisibilityResult | SecretsRefusal> {
  const decide = await addingPerson(
    deps,
    viewer,
    id,
    handle,
    'readers',
    (current) => publishedRevisionChanged(current, expected) || current.visibility !== 'restricted',
  );
  const decided = await changeCheckingSecrets(deps, viewer, id, expected, decide);
  return 'kind' in decided ? decided : audienceResult(id, decided);
}

/**
 * 指定した人だけのノートから、読める人を外す（DELETE /notes/{id}/readers/{handle}）。人も AI も同じ。外した人はすぐに読めなくなる。
 * 見せる相手を減らすだけなので公開先は照合せず、指定していない人（公開範囲が restricted でないときを含む）なら何も書かない。
 * 指定したあとに無効になった人も外せる
 */
export function removeReader(
  deps: Pick<NoteDeps, 'notes' | 'clock'>,
  viewer: Viewer,
  id: string,
  handle: string,
): Promise<RemovePersonResult> {
  return removePerson(deps, viewer, id, handle, 'readers');
}

/**
 * 共同編集者を足す（PUT /notes/{id}/co-editors/{handle}）。足せるのは持ち主だけ。人も AI も同じ。
 * 足した人は、下書きとすべての版を読め、内容を書き換えて公開できる。公開範囲・共同編集者・ゴミ箱は変えられない。
 * 非公開ノートでは選べず（本人だけが読むノートのため）、target_changed でいまの下書きを返す。足した人に下書きを見せる明示の操作なので、
 * 公開中の版は照合せず、秘密情報でも止めない（下書きには、確かめる前の書きかけがいつもありうる）。
 * 足せるのは有効な人だけで、もう足した人と持ち主なら何も書かない
 */
export async function addCoEditor(
  deps: Pick<NoteDeps, 'notes' | 'users' | 'clock'>,
  viewer: Viewer,
  id: string,
  handle: string,
): Promise<ChangeVisibilityResult> {
  const decide = await addingPerson(
    deps,
    viewer,
    id,
    handle,
    'coEditors',
    (current) => current.visibility === 'private',
  );
  const { decision, draft } = await deps.notes.changeAccess(id, decide);
  // decide は秘密情報で断らない
  if (decision.kind === 'secrets') throw new Error(`ノート ${id} を秘密情報で断りました`);
  return audienceResult(id, { decision, draft });
}

/**
 * 共同編集者を外す（DELETE /notes/{id}/co-editors/{handle}）。外せるのは持ち主だけ。外した人は、すぐに下書きを読めず書けなくなる。
 * 外した人が編集していたら、書いた分は下書きに残り、セッションはふだんどおり時間で区切るか、だれかが引き継ぐと閉じる。
 * 共同編集者でない人なら何も書かない。無効になった人も外せる
 */
export function removeCoEditor(
  deps: Pick<NoteDeps, 'notes' | 'clock'>,
  viewer: Viewer,
  id: string,
  handle: string,
): Promise<RemovePersonResult> {
  return removePerson(deps, viewer, id, handle, 'coEditors');
}

export type TakeOverResult =
  { kind: 'conflict'; current: NoteDraft } | { kind: 'taken_over'; draft: NoteDraft } | Denied;

/**
 * ほかの人が編集しているノートを引き継ぐ（POST /notes/{id}/takeover）。編集していた人のセッションを、いまの下書きでその人の割り込みの版に
 * して閉じ、同じトランザクションで viewer のセッションを開く。書いた分は版に残り、編集していた人の次の保存は being_edited になる。
 * 開いたセッションは、viewer が書かないまま止まれば、版を作らずに時間で閉じる。だれも編集していないか、viewer が編集していれば何も書かない。
 * 編集していた人の承諾は求めない（席を外した人を待って、だれも書けなくなるため）。
 * 書く画面を開いている人のための操作なので、トークンからは受け付けない（SessionViewer しか受け取らない）。受け付けると、AI が人の編集を続けて中断できる
 */
export async function takeOverEditing(
  deps: Pick<NoteDeps, 'ids' | 'clock'> & { notes: Pick<NoteRepository, 'closeSession'> },
  viewer: SessionViewer,
  id: string,
  sessionGeneration: number,
): Promise<TakeOverResult> {
  const at = deps.clock.now();
  let changed = false;
  let refusal: Denied | null = null;
  const { draft } = await deps.notes.closeSession(id, (current): SessionClosing | null => {
    const answer = denyWrite(current, viewer);
    if (answer?.kind !== 'being_edited') {
      refusal = answer;
      return null;
    }
    // ここに来るのはほかの人のセッションが開いているときだけで、型を絞るために確かめる
    if (current === null || current.session === null) return null;
    // 本文の番号は引き継ぎでは変わらず、同じ人が編集を始め直すこともある。
    if (current.sessionGeneration !== sessionGeneration) {
      changed = true;
      return null;
    }
    const revision = sessionRevision(deps.ids, current, current.session, 'interrupted');
    return {
      revision,
      next: { editorId: viewer.userId, startedAt: at },
      at,
      events: createdEvents(id, [revision]),
    };
  });
  if (changed) return { kind: 'conflict', current: decidedDraft(id, draft) };
  return refusal ?? { kind: 'taken_over', draft: decidedDraft(id, draft) };
}

export type TrashNoteResult =
  { kind: 'trashed' } | { kind: 'conflict' } | { kind: 'not_found' } | { kind: 'forbidden' };

// 同じ内容のまま復元した場合も、前に開いた画面から移せないようにする。
// 人の並びと表示名は確認の対象にしない。無効になった人は読めなくなるため区別する。
export function trashScope(
  note: Pick<NoteDraft, 'trashGeneration' | 'visibility' | 'readers' | 'coEditors'>,
): string {
  const people = (users: NoteDraft['readers']) =>
    users.map(({ id, disabled }) => JSON.stringify([id, disabled])).toSorted();
  return JSON.stringify([
    note.trashGeneration,
    note.visibility,
    people(note.readers),
    people(note.coEditors),
  ]);
}

/**
 * ノートをゴミ箱に移す（DELETE /notes/{id}）。人も AI も同じ。完全に消す予定の日時は TRASH_RETENTION_DAYS 日後。
 * 公開範囲・下書き・公開中の版はそのまま残し、戻せば元どおりに見える。ゴミ箱のノートは本人にも読めないので、
 * 二度目は not_found。管理権限を確かめ、ロックした行の下書き・公開版・世代・公開先のいずれかが確認時と違えば移さず conflict を返す
 */
export async function trashNote(
  deps: Pick<NoteDeps, 'notes' | 'clock'>,
  viewer: Viewer,
  id: string,
  seen: Pick<NoteDraft, 'version' | 'publishedRevision'>,
  matchesScope: (scope: string) => boolean,
): Promise<TrashNoteResult> {
  return moveToTrash(
    deps,
    viewer,
    id,
    (current) =>
      current.version === seen.version &&
      !publishedRevisionChanged(current, seen) &&
      matchesScope(trashScope(current)),
  );
}

/** trashNote の本体。ロックした行が allowed の条件を満たさなければ何も書かずに conflict を返す */
export async function moveToTrash(
  deps: Pick<NoteDeps, 'notes' | 'clock'>,
  viewer: Viewer,
  id: string,
  allowed: (current: NoteForUpdate) => boolean,
): Promise<TrashNoteResult> {
  const at = deps.clock.now();
  const { decision } = await deps.notes.changeAccess(id, (current): NoteAccessDecision => {
    const refusal = denyManage(current, viewer);
    if (refusal !== null || current === null) return refusal ?? { kind: 'not_found' };
    if (!allowed(current)) return { kind: 'unchanged' };
    return {
      kind: 'write',
      change: {
        ...keptAccess(current),
        at,
        trash: {
          deletedAt: at,
          purgeAfter: new Date(at.getTime() + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000),
        },
        share: null,
        events: [{ type: 'note.trashed', noteId: id }],
      },
    };
  });
  if (decision.kind === 'write') return { kind: 'trashed' };
  if (decision.kind === 'unchanged') return { kind: 'conflict' };
  return decision.kind === 'forbidden' ? decision : { kind: 'not_found' };
}

export type RestoreNoteResult =
  | { kind: 'restored'; draft: NoteDraft }
  | { kind: 'not_found' }
  | { kind: 'daily_conflict' }
  | { kind: 'trash_changed' };

/**
 * ゴミ箱のノートを戻す（POST /notes/{id}/restore）。人も AI も同じ。公開範囲・下書き・公開中の版は移す前のまま。
 * 日付を指定しなければ通常のノートに戻す。指定すると元の日の「今日のメモ」に戻す。
 * 日付が違うか、同じ日に別のメモがあれば daily_conflict を返し、ゴミ箱に残す。
 * 確認した世代が違えば trash_changed を返す。同じ世代で復元済みなら指定日が違うときだけ daily_conflict とし、ほかは何も書かずにいまの下書きを返す。
 * 戻せるのは持ち主だけ。ほかの人には、管理者でも、ゴミ箱にあるかどうかによらず not_found を返し、ゴミ箱にあることを明かさない
 */
export async function restoreNote(
  deps: Pick<NoteDeps, 'notes' | 'clock'>,
  viewer: Viewer,
  id: string,
  trashGeneration: number,
  dailyDate?: string,
): Promise<RestoreNoteResult> {
  const at = deps.clock.now();
  const decided = await deps.notes.changeAccess(id, (current): NoteAccessDecision => {
    if (current === null || current.ownerId !== viewer.userId) return { kind: 'not_found' };
    if (current.trashGeneration !== trashGeneration)
      return { kind: 'target_changed', trashChanged: true };
    if (dailyDate !== undefined && current.dailyDate !== dailyDate)
      return { kind: 'target_changed' };
    if (current.deletedAt === null) return { kind: 'unchanged' };
    return {
      kind: 'write',
      change: {
        ...keptAccess(current),
        at,
        restoreDailyDate: dailyDate,
        trash: null,
        share: null,
        events: [{ type: 'note.restored', noteId: id }],
      },
    };
  });
  const { decision } = decided;
  if (decision.kind === 'not_found' || decision.kind === 'forbidden') return { kind: 'not_found' };
  if (decision.kind === 'target_changed')
    return decision.trashChanged ? { kind: 'trash_changed' } : { kind: 'daily_conflict' };
  return { kind: 'restored', draft: decidedDraft(id, decided.draft) };
}

/** 自分のゴミ箱の 1 件。provisionalTitle は listDrafts のものと同じ */
export interface TrashListItem {
  note: TrashedNote;
  opening: string | null;
  provisionalTitle: string | null;
}

/**
 * 自分のゴミ箱（GET /trash）。管理者でも、ほかの人のゴミ箱は見せない。並びは移した日時の新しい順。
 * 題のないノートには、どれを戻すか見分けられるよう、listDrafts と同じ決まりで仮見出しを付ける
 */
export async function listTrash(
  deps: Pick<NoteDeps, 'notes' | 'secrets' | 'clock'>,
  viewer: Viewer,
): Promise<TrashListItem[]> {
  return withRecoveryPreviews(deps, viewer, await deps.notes.listTrash(viewer.userId));
}

/** 仮見出しと書き出しを作るために、本文の先頭を一度に読むノートの数 */
const RECOVERY_PREVIEW_BATCH = 100;

/**
 * 仮見出しと書き出しを作るのにかける時間の上限（ミリ秒）。過ぎたら、残りは本文を読まずに付けない。
 * 分けて調べると、秘密情報の検査の時間の上限が分けた数だけ延び、多くのノートをためた人の一覧が返らず、その人の公開の検査も待たせる
 */
const RECOVERY_PREVIEW_TIME_MS = 3000;

/** 秘密の鍵の始まりの行。検査は終わりの行まで見て秘密の鍵とみなすので、途中で切った本文からは見つけられない */
const PRIVATE_KEY_START = /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY/i;

/**
 * 戻すノートを見分けるための仮見出しと書き出しを、ノートごとに付ける。
 * 件数に上限のない一覧で使うので、本文は先頭だけを少しずつ読む（全部の本文を一度に読むと、API のメモリーを使い切らせられる）
 */
export async function withRecoveryPreviews<T extends { id: string; title: string }>(
  deps: Pick<NoteDeps, 'notes' | 'secrets' | 'clock'>,
  viewer: Viewer,
  notes: readonly T[],
): Promise<{ note: T; provisionalTitle: string | null; opening: string | null }[]> {
  const items = [];
  const deadline = deps.clock.now().getTime() + RECOVERY_PREVIEW_TIME_MS;
  for (let i = 0; i < notes.length; i += RECOVERY_PREVIEW_BATCH) {
    const batch = notes.slice(i, i + RECOVERY_PREVIEW_BATCH);
    if (deps.clock.now().getTime() >= deadline) {
      items.push(...batch.map((note) => ({ note, provisionalTitle: null, opening: null })));
      continue;
    }
    const starts = await deps.notes.draftBodyStarts(
      viewer.userId,
      batch.map((note) => note.id),
      BODY_START_LENGTH,
    );
    items.push(
      ...(await Promise.all(
        batch.map(async (note) => {
          const body = starts.get(note.id) ?? '';
          if (body.length >= BODY_START_LENGTH && PRIVATE_KEY_START.test(body)) {
            return { note, provisionalTitle: null, opening: null };
          }
          const draft = { title: note.title, body };
          return { note, ...(await recoveryPreview(deps, viewer, draft)) };
        }),
      )),
    );
  }
  return items;
}

async function recoveryPreview(
  deps: Pick<NoteDeps, 'secrets'>,
  viewer: Viewer,
  note: Pick<NoteDraft, 'title' | 'body'>,
) {
  const provisionalTitle = note.title.trim() === '' ? provisionalTitleOf(note.body) : null;
  const opening = viewer.kind === 'session' ? openingOf(note) : null;
  const shown =
    (provisionalTitle !== null || opening !== null) && (await showsBody(deps, viewer, note));
  return shown ? { provisionalTitle, opening } : { provisionalTitle: null, opening: null };
}

/** 自分の下書きの一覧の 1 件。provisionalTitle は題のない下書きの仮見出しで、題があるか出せなければ null */
export interface DraftListItem {
  draft: DraftListPage['drafts'][number];
  provisionalTitle: string | null;
  /** 語で探したとき、下書きの本文の一致したところの抜粋（題だけの一致なら本文の書き出し）。探していないか出せなければ null */
  excerpt: string | null;
}

/**
 * 自分の下書きの一覧（GET /me/drafts）。まだ公開していないノートと、公開したあとに公開していない変更があるノートの下書きを、
 * 下書きを更新した日時の新しい順に返す。管理者でも、ほかの人の下書きは返さない。ゴミ箱のノートは含めない。
 * 題のない下書きには、本文から作った仮見出し（provisionalTitleOf）を付ける。本文に秘密情報のおそれがあるか調べきれなければ
 * （仮見出しに出るのは本文だけなので、題とタグは調べない）、本文の断片を一覧に出さないよう付けない。
 * terms があれば、どの語も下書きの題か本文に含むものだけを返し、抜粋を付ける（公開中の版を探す searchNotes とは別に、本人にだけ返す）。
 * 書いてすぐ探せるよう、索引を作らずに下書きそのものを探す
 */
export async function listDrafts(
  deps: Pick<NoteDeps, 'notes' | 'secrets'>,
  viewer: Viewer,
  page: TextSearch & {
    state?: 'drafts' | 'unpublished';
    after?: NoteCursor;
    limit: number;
  },
): Promise<{ items: DraftListItem[]; next: NoteCursor | null }> {
  const { drafts, next } = await deps.notes.listDrafts({ userId: viewer.userId, ...page });
  const items = await Promise.all(
    drafts.map(async (draft) => {
      const candidate = draft.title.trim() === '' ? provisionalTitleOf(draft.body) : null;
      const excerpt = draftExcerpt(draft, page);
      if (candidate === null && excerpt === null) {
        return { draft, provisionalTitle: null, excerpt: null };
      }
      const safe = await showsBody(deps, viewer, draft);
      return {
        draft,
        provisionalTitle: safe ? candidate : null,
        excerpt: safe ? excerpt : null,
      };
    }),
  );
  return { items, next };
}

/** 自分のノートの一覧の 1 件。opening は題の下に出す書き出し（openingOf）で、出せなければ null */
export interface OwnNoteItem extends DraftListItem {
  opening: string | null;
  /** 共同編集のノートの持ち主。自分のノートなら null */
  owner: NoteOwner | null;
}

/**
 * 自分のノートの一覧（GET /me/notes）。公開したかによらず自分のノートの下書きを、留めたものを先に、下書きを更新した日時の新しい順に返す。
 * state が co_editing なら、代わりに自分が共同編集者になっているほかの人のノートを、持ち主を添えて返す。留めるのは持ち主だけのものなので、
 * 留めたかによらず並べ、留めたことも見せない。
 * 管理者でも、共同編集者でなければほかの人のノートは返さない。ゴミ箱のノートは含めない。
 * terms があれば、listDrafts と同じく下書きを探して抜粋を付ける。
 * 仮見出しと書き出しと抜粋は本文の断片なので、listDrafts と同じく、秘密情報のおそれがあるか調べきれなければ付けない
 */
export async function listOwnNotes(
  deps: Pick<NoteDeps, 'notes' | 'secrets'> & { users: Pick<UserRepository, 'findById'> },
  viewer: Viewer,
  page: TextSearch & {
    state: Exclude<DraftState, 'drafts'>;
    tag?: string;
    title?: string;
    dailyDate?: string;
    after?: DraftCursor;
    limit: number;
  },
): Promise<{ items: OwnNoteItem[]; next: DraftCursor | null }> {
  const coEditing = page.state === 'co_editing';
  const { drafts: found, next } = await deps.notes.listDrafts({
    userId: viewer.userId,
    ...page,
    pinnedFirst: !coEditing,
    tag: page.tag === undefined ? undefined : tagKey(page.tag),
  });
  const drafts = coEditing ? found.map((draft) => ({ ...draft, pinned: false })) : found;
  const owners = await findPeople(
    deps.users,
    coEditing ? drafts.map((draft) => draft.ownerId) : [],
  );
  const items = await Promise.all(
    drafts.map(async (draft) => {
      const provisionalTitle = draft.title.trim() === '' ? provisionalTitleOf(draft.body) : null;
      const owner = owners.get(draft.ownerId) ?? null;
      const opening = openingOf(draft);
      const excerpt = draftExcerpt(draft, page);
      if (provisionalTitle === null && opening === null && excerpt === null) {
        return { draft, owner, provisionalTitle, opening, excerpt };
      }
      return (await showsBody(deps, viewer, draft))
        ? { draft, owner, provisionalTitle, opening, excerpt }
        : { draft, owner, provisionalTitle: null, opening: null, excerpt: null };
    }),
  );
  return { items, next };
}

/**
 * 自分のノートを一覧（GET /me/notes）の先頭に留める（pinned が true）か外す（false）（PUT / DELETE /notes/{id}/pin）。何度送っても同じ結果になる。
 * 内容を変えないので、更新した日時もバージョン番号も変えない。自分のノートでなければ（ない・ほかの人の・ゴミ箱）、管理者でも null
 */
export async function setPin(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
  pinned: boolean,
): Promise<{ pinned: boolean } | null> {
  return (await deps.notes.setPinned(id, viewer.userId, pinned)) ? { pinned } : null;
}

/** ids のうち、readerId の人に見せてよいノート（一覧（listNotes）に並ぶもの）の見出しを、ID ごとに返す */
export async function readableNotes(
  deps: { notes: Pick<NoteRepository, 'findSummaries'> },
  readerId: string,
  ids: string[],
): Promise<Map<string, NoteSummary>> {
  if (ids.length === 0) return new Map();
  const found = await deps.notes.findSummaries([...new Set(ids)], readerId);
  return new Map(found.filter((note) => note.published).map((note) => [note.id, note]));
}

export type Successor = Pick<NoteSummary, 'id' | 'title' | 'status'> & {
  stop?: 'cycle' | 'limit';
  current?: Pick<NoteSummary, 'id' | 'title'>;
};

/**
 * 保存時に隠れていた案内が後から読めると、既にある案内でも同じノートに戻りうる。
 * 公開範囲の変更や引き継ぎで持ち主が読めなくなった先は、持ち主の画面から外せないので誰にも出さない。
 * 途中でも各案内元で表示しないリンクはたどらず、その先の循環から隠れたつながりを推測できないようにする。
 * 読めない先の存在や題を知らせないため、未選択・削除・ゴミ箱と同じく、そこで案内が終わったものとする。
 * 循環しても持ち主がリンクを外せるように、直接の案内先は返す。
 */
export async function findSuccessor(
  deps: { notes: Pick<NoteRepository, 'findSuccessorStep'> },
  viewer: Viewer,
  { id, owner, successorId }: Pick<Note, 'id' | 'successorId'> & { owner: { id: string } },
): Promise<Successor | null> {
  const seen = new Set([id]);
  let first: Successor | null = null;
  let from = owner.id;
  let next = successorId;
  while (next !== null) {
    const step = await deps.notes.findSuccessorStep(next, from, viewer.userId);
    if (!step) break;
    first ??= { id: step.id, title: step.title, status: step.status };
    if (seen.has(step.id)) return { ...first, stop: 'cycle' };
    // 起点を除く16件まで。17件目も読めた場合だけ長い案内と分かる。
    if (seen.size > 16) return { ...first, stop: 'limit' };
    if (step.successorId === null && step.status === 'normal' && step.id !== first.id) {
      return { ...first, current: { id: step.id, title: step.title } };
    }
    seen.add(step.id);
    from = step.ownerId;
    next = step.successorId;
  }
  return first;
}

export type SetNoteStatusResult =
  | { kind: 'changed'; status: NoteStatus; successor: Successor | null }
  | { kind: 'not_found' }
  | { kind: SuccessorError };

/**
 * 自分のノートに「この情報は古い」の印を付ける（outdated）か外し（normal）、印と一緒に、代わりに読む新しいノートを選ぶ
 * （PUT /notes/{id}/status）。変えられるのは持ち主だけなので、viewer が読めるかを確かめる。選べるのは、viewer が読める、公開したことのあるほかのノートだけ。
 * 内容を変えないので、更新した日時もバージョン番号も変えない。自分のノートでなければ（ない・ほかの人の・ゴミ箱）、管理者でも not_found
 */
export async function setNoteStatus(
  deps: {
    notes: Pick<NoteRepository, 'findSummaries' | 'setStatus' | 'findSuccessorStep'>;
    clock: Clock;
  },
  viewer: Viewer,
  id: string,
  change: StatusChange,
): Promise<SetNoteStatusResult> {
  const readable = async (noteId: string) =>
    (await readableNotes(deps, viewer.userId, [noteId])).get(noteId) ?? null;
  const { successorId } = change;
  // パスの ID は大文字でも同じノートを指す
  const chosen =
    successorId == null || successorId === id.toLowerCase() ? null : await readable(successorId);
  if (successorId != null && chosen === null) return { kind: 'successor_unavailable' };
  const state = await deps.notes.setStatus(id, viewer.userId, change, deps.clock.now());
  if (state === null) return { kind: 'not_found' };
  if (typeof state === 'string') return { kind: state };
  if (state.successorId === null) return { kind: 'changed', status: state.status, successor: null };
  // 保存しても長い案内にはリンクを出さない。閲覧時と同じ条件で、止めた理由も返す。
  let successor = await findSuccessor(deps, viewer, {
    id: id.toLowerCase(),
    owner: { id: viewer.userId },
    successorId: state.successorId,
  });
  // 保存直後に相手が読めなくなっても、外したと誤解させないよう選択時に見た内容を返す。
  if (!successor && chosen?.id === state.successorId)
    successor = { id: chosen.id, title: chosen.title, status: chosen.status };
  return { kind: 'changed', status: state.status, successor };
}

/**
 * 自分のノートがコメントを受け付けるかを変える（PUT /notes/{id}/accepts-comments）。何度送っても同じ結果になる。
 * 内容を変えないので、更新した日時もバージョン番号も変えない。自分のノートでなければ（ない・ほかの人の・ゴミ箱）、管理者でも null
 */
export async function setAcceptsComments(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
  acceptsComments: boolean,
): Promise<{ acceptsComments: boolean } | null> {
  const changed = await deps.notes.setAcceptsComments(id, viewer.userId, acceptsComments);
  return changed ? { acceptsComments } : null;
}

/** タスクの担当。me は本文の @ で自分を呼んでいるもの、others は自分は呼ばずにほかの有効な人を呼んでいるもの、none はだれも呼んでいないもの */
export type TaskAssignee = 'me' | 'others' | 'none';

/** 済んでいないタスクのあるノート。tasks は文と行番号を本文の順に並べたもので、出せなければ null（あることだけを伝える） */
export interface OpenTasksItem {
  note: TaskNote;
  provisionalTitle: string | null;
  tasks: OpenTask[] | null;
  /** tasks に入れた先にも、済んでいないタスクがまだあるか */
  moreTasks: boolean;
}

/**
 * 未完了タスクの 1 回の要求で読む本文の長さ（文字数）の目安。取り出しは API のイベントループで動くので、これに届いたノートでページを終え、
 * 残りは続きで読む。1 件目は長くても必ず読むので、続きをたどれば最後まで進む
 */
export const OPEN_TASKS_SCAN_LENGTH = 1_000_000;

/** 未完了タスクを探すときに、DB から初めに読むノートの数。続きは、読んだ本文の長さから、使い切れると見込む数だけを読む（長い本文を読んで捨てない） */
const OPEN_TASKS_BATCH = 5;

/**
 * 自分に関わる、済んでいないタスク（GET /me/tasks）。自分のノートのタスクと、ほかの人のノートで自分を呼んでいるタスクを、
 * ノートの更新の新しい順に、タスクのあるノートだけ返す。assignee があれば、その担当のタスクだけにする。
 * 書けるノートは下書きを、読むだけのノートは公開中の版を読む（TaskNote）。管理者でも、読む人に並べるノートのほかは返さない。
 * ゴミ箱のノートと、タグ exceptTag の付いたノート（ひな形）は含めない。tag で絞るのは自分のノートだけなので、そのときはほかの人のノートを返さない。
 * [ ] をコードの中だけに書いたノートとひな形は読んだあとに除くので、続きがあっても limit 件より少なく（0 件のことも）返す。
 * 読んだ本文が OPEN_TASKS_SCAN_LENGTH に、取り出したタスクが OPEN_TASKS_MAX に届いたときも、そのノートまでで返す。
 * 本文に秘密情報のおそれがあるか調べきれなければ、listDrafts と同じく本文の断片を付けない
 */
export async function listOpenTasks(
  deps: Pick<NoteDeps, 'notes' | 'secrets' | 'users'>,
  viewer: Viewer,
  page: {
    exceptTag: string;
    tag?: string;
    assignee?: TaskAssignee;
    /** 本文の一部から、呼んでいる人のユーザー名を取り出す */
    handlesIn: (text: string) => string[];
    after?: NoteCursor;
    limit: number;
  },
): Promise<{ items: OpenTasksItem[]; next: NoteCursor | null }> {
  const { exceptTag, tag, assignee, handlesIn, limit } = page;
  const except = tagKey(exceptTag);
  const assigneesOf = assigneeReader(deps, viewer.userId);
  const items: { note: TaskNote; tasks: OpenTask[]; more: boolean }[] = [];
  let next = page.after ?? null;
  let read = 0;
  let batchSize = OPEN_TASKS_BATCH;
  let scanned = 0;
  let found = 0;
  do {
    const batch = await deps.notes.listTaskNotes({
      userId: viewer.userId,
      assigned: tag === undefined && (assignee === undefined || assignee === 'me'),
      tag: tag === undefined ? undefined : tagKey(tag),
      ...(next !== null && { after: next }),
      limit: Math.min(batchSize, limit - read),
    });
    next = batch.next;
    for (const note of batch.notes) {
      read++;
      // ひな形に書いたタスクは、入れた先のノートでやること
      if (note.tags.some((name) => tagKey(name) === except)) continue;
      const wanted = note.owner.id === viewer.userId ? assignee : 'me';
      // 担当で絞るときは、絞ったあとで OPEN_TASKS_MAX 件までにする。先に切ると、後ろにある自分の担当が出ない
      const { tasks, handles, more } =
        wanted === undefined
          ? openTasksOf(note.body)
          : openTasksOf(note.body, handlesIn, Number.POSITIVE_INFINITY);
      scanned += note.body.length;
      const assignees = wanted === undefined ? null : await assigneesOf(handles);
      const shown =
        assignees === null ? tasks : tasks.filter((_, index) => assignees[index] === wanted);
      found += Math.min(shown.length, OPEN_TASKS_MAX);
      if (shown.length > 0) {
        items.push({
          note,
          tasks: shown.slice(0, OPEN_TASKS_MAX),
          more: more || shown.length > OPEN_TASKS_MAX,
        });
      }
      if (scanned >= OPEN_TASKS_SCAN_LENGTH || found >= OPEN_TASKS_MAX) {
        // まとまりの途中で終えたら、そこから先を続きにする
        if (note !== batch.notes.at(-1)) next = { updatedAt: note.updatedAt, id: note.id };
        read = limit;
        break;
      }
    }
    batchSize = Math.max(
      1,
      Math.ceil(((OPEN_TASKS_SCAN_LENGTH - scanned) * read) / Math.max(1, scanned)),
    );
  } while (next !== null && read < limit);
  return {
    items: await Promise.all(
      items.map(async ({ note, tasks, more }) =>
        (await showsBody(deps, viewer, note))
          ? {
              note,
              tasks,
              moreTasks: more,
              provisionalTitle: note.title.trim() === '' ? provisionalTitleOf(note.body) : null,
            }
          : { note, tasks: null, moreTasks: false, provisionalTitle: null },
      ),
    ),
    next,
  };
}

/**
 * タスクごとに呼んでいる人のユーザー名（openTasksOf の handles）から、担当を決める関数を返す。
 * 有効な人でないユーザー名は、だれも呼んでいないとみなす。同じ名前は 1 度だけ調べる
 */
function assigneeReader({ users }: Pick<NoteDeps, 'users'>, userId: string) {
  const idOf = new Map<string, string | null>();
  return async (handles: string[][]): Promise<TaskAssignee[]> => {
    const unknown = [...new Set(handles.flat())].filter((handle) => !idOf.has(handle));
    for (const handle of unknown) idOf.set(handle, null);
    if (unknown.length > 0) {
      for (const person of await users.findActiveByHandles(unknown)) {
        idOf.set(person.handle, person.userId);
      }
    }
    return handles.map((called) => {
      const ids = called.flatMap((handle) => idOf.get(handle) ?? []);
      if (ids.includes(userId)) return 'me';
      return ids.length > 0 ? 'others' : 'none';
    });
  };
}

/**
 * 自分のノートと、共同編集のノートの数（GET /me/notes/counts）。タグの並びと表記は listTags と同じで、公開済みのノートにないタグは、自分の下書きでいちばん多い表記にする
 */
export async function countOwnNotes(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
): Promise<Omit<OwnNoteCounts, 'tags'> & { tags: TagCount[] }> {
  const counts = await deps.notes.countOwn(viewer.userId);
  const tags = await withSharedNames(deps, viewer, mergeTagNames(counts.tags));
  return { ...counts, tags: sortTagCounts(tags) };
}

/** 本文の断片を一覧に出してよいか。秘密情報のおそれがあるか調べきれなければ出さない */
async function showsBody(
  deps: Pick<NoteDeps, 'secrets'>,
  viewer: Viewer,
  draft: Pick<NoteDraft, 'body'>,
): Promise<boolean> {
  return isClean(await deps.secrets.scan(draft.body, viewer.userId));
}

/** 下書きの本文の一致したところの抜粋。言葉で探していなければ null。下書きは見出しを持たないので、本文全体を 1 つの節として探す */
function draftExcerpt(
  { title, body }: NoteDraft,
  { terms, wholeIdentifiers }: TextSearch,
): string | null {
  if (terms === undefined) return null;
  const evidence = searchEvidence({ title, body, headings: [] }, terms, [], { wholeIdentifiers });
  return 'excerpt' in evidence ? evidence.excerpt : null;
}

/** 完全に消したノートごとに記録するイベント */
const purgedEvents = (noteId: string): DomainEvent[] => [{ type: 'note.purged', noteId }];

/**
 * 完全削除のジョブ（毎時）。完全に消す予定の日時を過ぎたゴミ箱のノートを、版・タグ・リンクとともに消し、消した数を返す。
 * ほかのノートに書き込んだそのノートへのリンクは残り、たどると 404 になる。
 * ほかのモジュールの行（いいね）は、消したノートごとに記録する完全削除のイベントを受けて、そのモジュールが消す
 */
export function purgeTrash(deps: Pick<NoteDeps, 'notes' | 'clock'>): Promise<number> {
  return deps.notes.purgeTrashed(deps.clock.now(), purgedEvents);
}

/**
 * 自分のゴミ箱のノートを、予定の日時を待たずに 1 件だけ完全に消す（DELETE /trash/{id}）。消すものと残すものは purgeTrash と同じ。
 * 元に戻せないので、AI やスクリプトのトークンからは受け付けない（SessionViewer しか受け取らない）。
 * 確認した世代が違えば conflict、自分のゴミ箱になければ（ほかの人のノートは管理者でも）何もせず false
 */
export function purgeNote(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: SessionViewer,
  id: string,
  trashGeneration: number,
): Promise<boolean | 'conflict'> {
  return deps.notes.purgeTrashedNote(id, viewer.userId, purgedEvents, trashGeneration);
}

/**
 * 版の区切りのジョブ（1 分ごと）。止まってから 10 分か、始まってから 60 分経った人の編集セッションを、
 * その時点の本文で人の版にして閉じ、閉じた数を返す。候補はロックせずに選び、行をロックしてから判定し直す。
 * 選んだあとに自動保存や AI の書き込みがあっても、ロックした行で判定するので、書き込みを版から落とさず、
 * 同じセッションを二度区切らない
 */
export async function closeIdleSessions(
  deps: Pick<NoteDeps, 'notes' | 'ids' | 'clock'>,
): Promise<number> {
  const at = deps.clock.now();
  const candidates = (await deps.notes.listOpenSessions()).filter(
    ({ session }) => sessionCloseReason(session, at) !== null,
  );
  let closed = 0;
  for (const { noteId } of candidates) {
    const { decision: closing } = await deps.notes.closeSession(
      noteId,
      (current): SessionClosing | null => {
        const session = current?.session ?? null;
        if (current === null || session === null) return null;
        const reason = sessionCloseReason(session, at);
        if (reason === null) return null;
        const revision = sessionRevision(deps.ids, current, session, reason);
        return { revision, next: null, at, events: createdEvents(noteId, [revision]) };
      },
    );
    if (closing !== null) closed++;
  }
  return closed;
}

/**
 * 開いている人のセッションを、いまの本文で、編集していた人の版にする。
 * 版の番号は最新の版から続け、追加・削除文字数は最新の版の本文と比べる。引き継いでからまだ書いていなければ、版にするものがないので null
 */
function sessionRevision(
  ids: IdGenerator,
  current: NoteForUpdate,
  session: OpenSession,
  trigger: RevisionTrigger,
): NewRevision | null {
  if (session.lastEditedAt === null) return null;
  const latest = current.latestRevision;
  return newRevision(
    {
      id: ids.newId(),
      number: (latest?.number ?? 0) + 1,
      authorId: session.editorId,
      authorType: 'human',
      tokenId: null,
      startedAt: session.startedAt,
      endedAt: session.lastEditedAt,
      trigger,
      agentRevision: latest?.agentRevision ?? null,
    },
    { before: latest?.body ?? '', body: current.body },
  );
}

/**
 * 人の編集と混ぜず、書いた内容を独立した版にする書き込み（AI の書き込み）。開いている人のセッションがあれば、
 * 書く前の内容で人の版にして先に閉じ、そのあと書いた内容で viewer の版を作る。どちらも下書きの版で、公開はしない
 */
function standaloneRevisions(
  ids: IdGenerator,
  current: NoteForUpdate,
  write: {
    noteId: string;
    viewer: Viewer;
    trigger: RevisionTrigger;
    /** 人が前の版に戻すときの、戻した先の版の agentRevision */
    agentRevision?: number | null;
    body: string;
    at: Date;
  },
): Pick<NoteUpdate, 'history' | 'events'> {
  const { noteId, viewer, trigger, agentRevision = null, body, at } = write;
  const { session } = current;
  const interrupted =
    session === null ? null : sessionRevision(ids, current, session, 'interrupted');
  const number = (interrupted?.number ?? current.latestRevision?.number ?? 0) + 1;
  const revision = newRevision(
    {
      id: ids.newId(),
      number,
      authorId: viewer.userId,
      authorType: authorTypeOf(viewer),
      tokenId: viewer.kind === 'token' ? viewer.tokenId : null,
      startedAt: at,
      endedAt: at,
      trigger,
      // AI が戻したときも、人の続きを消していることがあるので、AI の書き込みとして扱う
      agentRevision: viewer.kind === 'token' ? number : agentRevision,
    },
    { before: current.body, body },
  );

  return {
    history: { kind: 'standalone', interrupted, revision },
    events: createdEvents(noteId, [interrupted, revision]),
  };
}

/** 作った版ごとのイベント。null は作らなかった版 */
const createdEvents = (noteId: string, revisions: (NewRevision | null)[]): DomainEvent[] =>
  revisions.flatMap((r) => (r === null ? [] : [revisionCreated(noteId, r)]));

/**
 * 公開中の版を新しく見せる前に調べる、秘密情報の検査の結果。opens（公開ノートにする）なら、以前全員に見せた版も調べる。
 * 版が見つからなければ、調べきれなかったことにする
 */
async function scanPublished(
  deps: Pick<NoteDeps, 'clock' | 'secrets'> & {
    notes: Pick<NoteRepository, 'listRevisions' | 'findRevision'>;
  },
  requestedBy: string,
  id: string,
  publishedRevision: number | null,
  opens: boolean,
): Promise<ContentScan> {
  const revision =
    publishedRevision === null ? null : await deps.notes.findRevision(id, publishedRevision, 'all');
  const shown =
    revision === null
      ? { findings: [], complete: false }
      : await scanContent(deps.secrets, requestedBy, revision);
  return opens ? scanSharedRevisions(deps, requestedBy, id, shown, publishedRevision) : shown;
}
