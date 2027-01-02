import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import type { AttachmentWriter } from '../domain/attachment.js';
import type { DomainEvent } from '../domain/event.js';
import type {
  AuthorCount,
  Backlink,
  LinkPreview,
  Note,
  NoteDraft,
  NoteOwner,
  NoteSummary,
  SessionViewer,
  StatusChange,
  TrashedNote,
  Viewer,
} from '../domain/note.js';
import { changedStatus, OPEN_TASKS_MAX } from '../domain/note.js';
import type { NoteRelation } from '../domain/relation.js';
import {
  type DiffStats,
  defaultRevisionSettings,
  type Revision,
  type RevisionScope,
  type RevisionTrigger,
} from '../domain/revision.js';
import { type TagNameCount, tagKey, tagOf } from '../domain/tag.js';
import type {
  BodyFile,
  DraftListPage,
  DraftListQuery,
  NoteAccessDecision,
  NoteCreation,
  NoteCursor,
  NoteForUpdate,
  NoteLinkRef,
  NoteListQuery,
  NotePublishDecision,
  NoteUpdateDecision,
  OpenSessionEntry,
  SecretScan,
  SessionClosing,
  TagCountQuery,
  TaskNote,
  TaskNoteQuery,
  User,
  UserRepository,
} from '../ports/index.js';
import { type Case, type CaseKey, collectCases, conform } from '../verification/conform.js';
import { modelCloseReason } from '../verification/revision-session/close-reason.js';
import {
  correctRules,
  IDLE_MINUTES,
  MAX_MINUTES,
  MAX_SESSION_MINUTES,
  MAX_WRITES,
  revisionSessionSpec,
  type SessionOperation,
  type SessionStep,
  type State,
  samePerson,
  twoPeople,
} from '../verification/revision-session/model.js';
import { publishTargetSpec } from '../verification/revision-session/publish-target.js';
import type { ContentSecret } from './content-secrets.js';
import {
  addCoEditor,
  addReader,
  changeVisibility,
  closeIdleSessions,
  countOwnNotes,
  createNote,
  editDraft,
  getDraft,
  getDraftSections,
  getNote,
  getPublicNote,
  getRevision,
  listAuthors,
  listBacklinks,
  listDrafts,
  listNotes,
  listOpenTasks,
  listOwnNotes,
  listRevisions,
  listTags,
  listTrash,
  type NoteDeps,
  previewLinks,
  previewMarkdown,
  publishNote,
  purgeNote,
  purgeTrash,
  removeCoEditor,
  removeReader,
  resolversFor,
  restoreNote,
  restoreRevision,
  setAcceptsComments,
  setNoteStatus,
  takeOverEditing,
  titleCandidates,
  trashNote,
  trashScope,
  updateNote,
} from './notes.js';
import { revertTokenWrites } from './token-writes.js';

declare module 'vitest' {
  interface ProvidedContext {
    extendedSession: boolean;
  }
}

const at = new Date('2026-11-26T10:00:00+09:00');

const human: SessionViewer = { kind: 'session', userId: 'u-owner', role: 'member' };
const ownFile: BodyFile = {
  attachmentId: 'f-owner',
  kind: 'image',
  imageSize: { width: 640, height: 480 },
  smallWidth: null,
};
const agent: Viewer = {
  kind: 'token',
  userId: 'u-owner',
  tokenId: 't-1',
  scopes: ['notes:write'],
};
const other: Viewer = { kind: 'session', userId: 'u-other', role: 'member' };
const admin: SessionViewer = { kind: 'session', userId: 'u-admin', role: 'admin' };
/** 管理者が発行したトークン */
const adminToken: Viewer = {
  kind: 'token',
  userId: 'u-admin',
  tokenId: 't-admin',
  scopes: ['notes:write'],
};

const note = (over: Partial<Note> = {}): Note => ({
  id: 'n-1',
  owner: { id: 'u-owner', handle: 'owner', displayName: '持ち主', disabled: false },
  published: true,
  title: '保存済みのタイトル',
  body: '保存済みの本文',
  renderedHtml: '<p>保存済みの本文</p>',
  headings: [],
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  visibility: 'public',
  readerIds: [],
  coEditorIds: [],
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  revision: 1,
  createdAt: at,
  updatedAt: at,
  firstPublishedAt: at,
  deletedAt: null,
  acceptsComments: true,
  successorId: null,
  ...over,
});

const draft = (over: Partial<NoteDraft> = {}): NoteDraft => ({
  trashGeneration: 0,
  createdByType: 'human',
  id: 'n-1',
  ownerId: 'u-owner',
  visibility: 'public',
  readers: [],
  coEditors: [],
  editing: null,
  deletedAt: null,
  title: '下書きのタイトル',
  tags: [],
  emoji: null,
  aiGenerated: false,
  body: '下書きの本文',
  relations: [],
  relationsChanged: false,
  version: 0,
  publishedRevision: null,
  hasUnpublishedChanges: false,
  hasUnpublishedAgentEdits: false,
  pinned: false,
  acceptsComments: true,
  status: 'normal',
  lastEditedByType: 'human',
  updatedAt: at,
  ...over,
});

/** 下書きの一覧が返す 1 件 */
const listed = (over: Partial<NoteDraft>): DraftListPage['drafts'][number] => ({
  ...draft(over),
  number: 1,
});

/** 読める人として指定した人。ID は u-<ユーザー名> */
const person = (handle: string): NoteOwner => ({
  id: `u-${handle}`,
  handle,
  displayName: handle,
  disabled: false,
});

const relation: NoteRelation = {
  id: 'rel-1',
  kind: 'exception_to',
  condition: 'push 済みのとき',
  source: { heading: 'a', evidence: '起点の文' },
  target: { noteId: 'n-2', revision: 1, heading: 'b', evidence: '相手の文' },
};

/** 最後まで調べて、何も見つからなかった検査の結果 */
const clean: SecretScan = { findings: [], complete: true };

const secretFinding = (over: Partial<ContentSecret> = {}): ContentSecret => ({
  place: 'body',
  revision: null,
  ruleId: 'test-secret',
  description: 'テスト用の秘密情報',
  line: 1,
  excerpt: 'SECR****',
  ...over,
});

/** ロックした行の公開中の版。ID と書いた人の種類と関係は、テストで見るときだけ書く */
type LockedPublished = Omit<
  NonNullable<NoteForUpdate['publishedRevision']>,
  'id' | 'authorType' | 'relations'
> &
  Partial<NonNullable<NoteForUpdate['publishedRevision']>>;

/** 更新や区切りのジョブがロックして読む行 */
const locked = ({
  publishedRevision = null,
  ...over
}: Omit<Partial<NoteForUpdate>, 'publishedRevision'> & {
  publishedRevision?: LockedPublished | null;
} = {}): NoteForUpdate => ({
  sessionGeneration: 1,
  trashGeneration: 1,
  ownerId: 'u-owner',
  visibility: 'public',
  readers: [],
  coEditors: [],
  deletedAt: null,
  version: 3,
  title: '前のタイトル',
  tags: [],
  emoji: null,
  aiGenerated: false,
  body: '前の本文',
  relations: [],
  session: null,
  latestRevision: {
    id: 'r-2',
    number: 2,
    body: '前の本文',
    authorType: 'human',
    agentRevision: null,
  },
  publishedRevision: publishedRevision && {
    id: 'r-published',
    authorType: 'human',
    relations: [],
    ...publishedRevision,
  },
  sharedRevision: null,
  lastFeedAt: null,
  ...over,
});

/** 公開したことのある、ロックした行。ほかの人も読めるが、書けない */
const lockedPublished = () =>
  locked({
    publishedRevision: {
      number: 2,
      title: '前のタイトル',
      tags: [],
      emoji: null,
      aiGenerated: false,
      body: '前の本文',
    },
  });

/** リポジトリが受け取ったものを覚えておく、テスト用の依存 */
function setup() {
  const created: NoteCreation[] = [];
  const stored = new Map<string, Note>();
  const drafts = new Map<string, NoteDraft>();
  /** ロックして読む行。update と closeSession は decide にこれを渡し、決めたものを decisions と closed に覚える */
  const lockedRows = new Map<string, NoteForUpdate>();
  const decisions: NoteUpdateDecision[] = [];
  const publications: NotePublishDecision[] = [];
  /** 下書きを変換した回数 */
  let renders = 0;
  /** 秘密情報を調べた本文。調べた順 */
  const scans: string[] = [];
  /** listOpenSessions が返す一覧。ロックせずに読むので、lockedRows と食い違ってよい */
  const listed: OpenSessionEntry[] = [];
  const closed = new Map<string, SessionClosing>();
  /** list が受け取った絞り込み */
  const listQueries: NoteListQuery[] = [];
  /** countTags が受け取った絞り込みと、返すタグ（表記ごと。author を付けると、その人のものだけを返す） */
  const tagQueries: TagCountQuery[] = [];
  const tagCounts: (TagNameCount & { author?: string })[] = [];
  /** countOwn が返す、自分の下書きのタグ */
  const ownTags: TagNameCount[] = [];
  /** listAuthors が受け取った探し方と、返す人 */
  const authorQueries: { text: string; readableBy: string; limit: number }[] = [];
  const authorCounts: AuthorCount[] = [];
  /** listAttachmentWriters が返す、ファイルを書き入れた人 */
  const attachmentWriters: AttachmentWriter[] = [];
  /** listWriters が返す、版を書いた人 */
  const writers: string[] = [];
  /**
   * resolveLinks が受け取った内部リンクと読む人。題のリンクは resolvable にある題だけをその ID に、
   * ID のリンクは linkable にある ID だけをその ID に解決する
   */
  const resolveQueries: { refs: NoteLinkRef[]; readableBy: string | null; writers?: string[] }[] =
    [];
  const resolvable = new Map<string, string>();
  const linkable = new Set<string>();
  /** listBacklinks が受け取ったリンク先と読む人と、返すノート */
  const backlinkQueries: { targetId: string; readableBy: string }[] = [];
  const backlinks: Backlink[] = [];
  /** findLinkPreviews が受け取ったノートと読む人と、返す下見（順番は決めない約束なので、ids の順にはそろえない） */
  const previewQueries: { ids: string[]; readableBy: string }[] = [];
  const previews: LinkPreview[] = [];
  /** ほかの人にノートを見せたことのある人 */
  const sharers = new Set<string>();
  /** changeAccess の decide が決めたもの */
  const accessChanges: NoteAccessDecision[] = [];
  /** listTrash が受け取った持ち主と、返すノート */
  const trashQueries: string[] = [];
  const trashed: TrashedNote[] = [];
  /** draftBodyStarts が返す本文（ID ごと）と、受け取った ID の数 */
  const trashedBodies = new Map<string, string>();
  const bodyReads: number[] = [];
  /** listDrafts が受け取った読み方と、返すページ */
  const draftQueries: DraftListQuery[] = [];
  const draftPage: DraftListPage = { drafts: [], next: null };
  const taskQueries: TaskNoteQuery[] = [];
  const taskPage: { notes: TaskNote[]; next: NoteCursor | null } = { notes: [], next: null };
  /** setAcceptsComments が受け取ったもの */
  const commentSettings: { id: string; ownerId: string; acceptsComments: boolean }[] = [];
  /** setStatus が受け取ったもの */
  const statusChanges: { id: string; ownerId: string; change: StatusChange; at: Date }[] = [];
  /** findSummaries が返せるノート（読める人の判定は接続口の共通テストが確かめる） */
  const summaries: NoteSummary[] = [];
  /** purgeTrashed が受け取った時刻と、消したノート n-purged に記録させるイベント。消した数は purgedCount を返す */
  const purges: { now: Date; events: DomainEvent[] }[] = [];
  const purgedCount = 2;
  /** purgeTrashedNote が受け取ったものと、消したノートに記録させるイベント。u-owner のゴミ箱の n-1 だけを消せる */
  const notePurges: { id: string; ownerId: string; events: DomainEvent[] }[] = [];
  /** ノートごとの版。listRevisions と findRevision は、接続口の約束どおりにこれを読む */
  const revisions = new Map<string, Revision[]>();
  /** ノートごとの、ほかの人に見せた版の番号と、1 つ前に見せた版から足した・消した文字数 */
  const shared = new Map<string, Map<number, DiffStats>>();
  /** scope で読む版。shared ならほかの人に見せた版だけを、1 つ前に見せた版と比べた文字数にして返す */
  const inScope = (noteId: string, scope: RevisionScope): Revision[] =>
    (revisions.get(noteId) ?? []).flatMap((r) => {
      if (scope === 'all') return [r];
      const stats = shared.get(noteId)?.get(r.number);
      return stats === undefined
        ? []
        : [{ ...r, charsAdded: stats.added, charsRemoved: stats.removed }];
    });
  let seq = 0;
  const deps: NoteDeps & { users: Pick<UserRepository, 'findById'> } = {
    notes: {
      create: async (c) => {
        created.push(c);
        const saved = draft({ id: c.id });
        drafts.set(c.id, saved);
        return { kind: 'created', draft: saved };
      },
      findById: async (id) => stored.get(id) ?? null,
      findDraft: async (id) => drafts.get(id) ?? null,
      findDraftHead: async () => null,
      update: async (id, decide) => {
        const decision = decide(lockedRows.get(id) ?? null);
        decisions.push(decision);
        if (decision.kind === 'write') {
          drafts.set(id, draft({ id, version: decision.update.version }));
        }
        return { decision, draft: drafts.get(id) ?? null };
      },
      publish: async (id, decide) => {
        const decision = decide(lockedRows.get(id) ?? null, null);
        publications.push(decision);
        if (decision.kind === 'publish') {
          drafts.set(id, draft({ ...drafts.get(id), id, publishedRevision: 9 }));
        }
        return { decision, draft: drafts.get(id) ?? null };
      },
      list: async (query) => {
        listQueries.push(query);
        return { notes: [], next: null };
      },
      findOwnedIds: async () => {
        throw new Error('ノートの操作では使わない');
      },
      findSummaries: async (ids) => summaries.filter(({ id }) => ids.includes(id)),
      findLinkPreviews: async (ids, readableBy) => {
        previewQueries.push({ ids, readableBy });
        return previews.filter((p) => ids.includes(p.note.id));
      },
      findRevisionNumbers: async () => new Map(),
      hasSharedNotes: async (ownerId) => sharers.has(ownerId),
      listOwnDraftsAfter: async () => [],
      listPublicAfter: async () => [],
      findPublishedBodies: async () => [],
      countTags: async (query) => {
        tagQueries.push(query);
        return tagCounts
          .filter((t) => query.author === undefined || t.author === query.author)
          .filter((t) => query.keys === undefined || query.keys.includes(t.key));
      },
      listIds: async () => [],
      listAuthors: async (query) => {
        authorQueries.push(query);
        return authorCounts;
      },
      resolveLinks: async (refs, readableBy, writers) => {
        resolveQueries.push({ refs, readableBy, ...(writers && { writers }) });
        return refs.map((ref) => ({
          ...ref,
          targetId:
            ref.kind === 'title'
              ? (resolvable.get(ref.title) ?? null)
              : ref.kind === 'id' && linkable.has(ref.id)
                ? ref.id
                : null,
        }));
      },
      listBacklinks: async (targetId, readableBy) => {
        backlinkQueries.push({ targetId, readableBy });
        return backlinks;
      },
      listMentions: async () => {
        throw new Error('ノートの操作では使わない');
      },
      listRelations: async () => {
        throw new Error('使わない');
      },
      listOutgoingLinks: async () => {
        throw new Error('ノートの操作では使わない');
      },
      findPublishedByTitles: async () => {
        throw new Error('ノートの操作では使わない');
      },
      countBacklinks: async () => {
        throw new Error('ノートの操作では使わない');
      },
      listPublished: async () => {
        throw new Error('ノートの操作では使わない');
      },
      countHumanRevisionsByDay: async () => {
        throw new Error('ノートの操作では使わない');
      },
      listRevisions: async (noteId, scope) =>
        inScope(noteId, scope)
          .toSorted((a, b) => b.number - a.number)
          .map(({ body, tags, emoji, aiGenerated, relations, ...summary }) => summary),
      findRevision: async (noteId, number, scope) =>
        inScope(noteId, scope).find((r) => r.number === number) ?? null,
      sharedPublishedRevisions: async () => new Set<string>(),
      isPublishedRevision: async () => {
        throw new Error('ノートの操作では使わない');
      },
      usedAttachmentIds: async () => {
        throw new Error('ノートの操作では使わない');
      },
      listAttachmentWriters: async () => attachmentWriters,
      listWriters: async () => writers,
      listTokenWrites: async () => {
        throw new Error('使わない');
      },
      isAttachmentListedFor: async () => {
        throw new Error('ノートの操作では使わない');
      },
      listOpenSessions: async () => listed,
      closeSession: async (id, decide) => {
        const closing = decide(lockedRows.get(id) ?? null);
        if (closing !== null) closed.set(id, closing);
        return { decision: closing, draft: drafts.get(id) ?? null };
      },
      transferPreview: async () => {
        throw new Error('ノートの操作では使わない');
      },
      transferNotes: async () => {
        throw new Error('ノートの操作では使わない');
      },
      changeAccess: async (id, decide) => {
        const decision = decide(lockedRows.get(id) ?? null);
        accessChanges.push(decision);
        if (decision.kind === 'write') {
          const { visibility, trash } = decision.change;
          const deletedAt = trash?.deletedAt ?? null;
          const people = (ids: string[]) => ids.map((userId) => person(userId.replace('u-', '')));
          const readers = people(decision.change.readerIds);
          const coEditors = people(decision.change.coEditorIds);
          drafts.set(
            id,
            draft({ ...drafts.get(id), id, visibility, readers, coEditors, deletedAt }),
          );
        }
        return { decision, draft: drafts.get(id) ?? null };
      },
      listTrash: async (ownerId) => {
        trashQueries.push(ownerId);
        return trashed;
      },
      draftBodyStarts: async (_userId, ids, length) => {
        bodyReads.push(ids.length);
        return new Map(
          ids.flatMap((id) => {
            const body = trashedBodies.get(id);
            return body === undefined ? [] : [[id, body.slice(0, length)] as const];
          }),
        );
      },
      setAcceptsComments: async (id, ownerId, acceptsComments) => {
        commentSettings.push({ id, ownerId, acceptsComments });
        return ownerId === 'u-owner';
      },
      listOwnRestricted: async () => [],
      countOwn: async () => ({
        all: 0,
        unpublished: 0,
        changed: 0,
        public: 0,
        restricted: 0,
        private: 0,
        co_editing: 0,
        tags: ownTags,
      }),
      setPinned: async () => true,
      setRelationHidden: async () => true,
      findSuccessorStep: async (id) => {
        const found = summaries.find((item) => item.id === id);
        return found ? { ...found, ownerId: found.owner.id, successorId: null } : null;
      },
      setStatus: async (id, ownerId, change, at) => {
        statusChanges.push({ id, ownerId, change, at });
        return ownerId === 'u-owner'
          ? changedStatus({ status: 'normal', successorId: null }, change)
          : null;
      },
      listDrafts: async (query) => {
        draftQueries.push(query);
        return draftPage;
      },
      listTaskNotes: async (query) => {
        taskQueries.push(query);
        return taskPage;
      },
      purgeTrashed: async (now, eventsFor) => {
        purges.push({ now, events: eventsFor('n-purged') });
        return purgedCount;
      },
      purgeTrashedNote: async (id, ownerId, eventsFor) => {
        notePurges.push({ id, ownerId, events: eventsFor(id) });
        return id === 'n-1' && ownerId === 'u-owner';
      },
      listChanges: async () => [],
      latestChangeSeq: async () => 0,
      latestChangeSeqs: async () => new Map(),
      latestPublicLink: async () => null,
    },
    // 有効な人は bob だけ
    users: {
      findActiveByHandles: async (handles) =>
        handles.includes('bob') ? [{ userId: 'u-bob', handle: 'bob', displayName: 'ボブ' }] : [],
      findById: async (id) =>
        ({ id, handle: id, displayName: id, disabled: false, email: `${id}@example.com` }) as User,
    },
    ids: { newId: () => `id-${++seq}` },
    clock: { now: () => at },
    // 「TOO_COMPLEX」を含む本文は、時間の上限までに変換しきれなかったとする。
    // [[タイトル]] は resolve で ID が見つかればそのノートへのリンクにし、見つからなければそのまま残す。
    // ](/notes/ID) は ID のリンクとして集め、HTML は書いたまま残す。抜粋は本文の 1 行目、リンクのまわりはリンク先の ID を書いた文
    markdown: {
      render: async (markdown, resolve) => {
        renders++;
        if (markdown.includes('TOO_COMPLEX')) return null;
        const refs: NoteLinkRef[] = [
          ...[...new Set([...markdown.matchAll(/\[\[(.+?)\]\]/g)].map((m) => m[1] ?? ''))].map(
            (title) => ({ kind: 'title', title }) as const,
          ),
          ...[
            ...new Set([...markdown.matchAll(/\]\(\/notes\/(.+?)\)/g)].map((m) => m[1] ?? '')),
          ].map((id) => ({ kind: 'id', id }) as const),
        ];
        const links = refs.length === 0 ? [] : await resolve.links(refs);
        // @ユーザー名 は、有効な人が見つかればその人の ID へのリンクにし、最初に呼んだ行を一文とする
        const handles = [...new Set([...markdown.matchAll(/@([a-z]+)/g)].map((m) => m[1] ?? ''))];
        const called = handles.length === 0 ? [] : await resolve.mentions(handles);
        // 画像は、縦横が分かれば width を付ける
        const files = [...markdown.matchAll(/\/files\/(.+?)\//g)].map((m) => m[1] ?? '');
        const uploaded = files.length === 0 ? [] : await resolve.files(files);
        const html = markdown
          .replace(/!\[\]\(\/files\/(.+?)\/\)/g, (_, id: string) => {
            const width = uploaded.find((file) => file.attachmentId === id)?.imageSize?.width;
            return `<img${width === undefined ? '' : ` width="${width}"`}>`;
          })
          .replace(/\[\[(.+?)\]\]/g, (link, title: string) => {
            const id = links.find((l) => l.kind === 'title' && l.title === title)?.targetId;
            return id == null ? link : `<a href="/notes/${id}">${title}</a>`;
          })
          .replace(/@([a-z]+)/g, (mention, handle: string) => {
            const user = called.find((c) => c.handle === handle);
            return user === undefined ? mention : `<a href="/users/${user.userId}">${mention}</a>`;
          });
        return {
          html: `<p>${html}</p>`,
          links,
          excerpt: markdown.split('\n')[0] ?? '',
          linkContexts: new Map(
            links.flatMap((l) =>
              l.targetId === null
                ? []
                : [[l.targetId, { heading: null, sentence: `${l.targetId} への文` }] as const],
            ),
          ),
          mentions: called.map(({ userId, handle }) => ({
            userId,
            sentence: markdown.split('\n').find((line) => line.includes(`@${handle}`)) ?? '',
          })),
          // 行頭の「## 題」を見出しとし、題をそのままアンカーにする
          headings: [...markdown.matchAll(/^(#{1,6}) (.+)$/gm)].map((m) => ({
            depth: m[1]?.length ?? 0,
            text: m[2] ?? '',
            anchor: m[2] ?? '',
            offset: m.index,
          })),
        };
      },
    },
    // u-owner がアップロードした画像 f-owner だけがある
    attachments: {
      findUploaded: async (writers) =>
        writers.some((w) => w.attachmentId === 'f-owner' && w.writerId === 'u-owner')
          ? [ownFile]
          : [],
    },
    // 「SECRET」を含む行を秘密情報として見つける。「TOO_LONG」があれば調べきれなかったとする
    secrets: {
      scan: async (text) => {
        scans.push(text);
        return {
          findings: text
            .split('\n')
            .flatMap((line, i) =>
              line.includes('SECRET') ? [secretFinding({ line: i + 1, excerpt: line })] : [],
            ),
          complete: !text.includes('TOO_LONG'),
        };
      },
    },
  };
  const onlyCreation = () => {
    expect(created).toHaveLength(1);
    return created[0] as NoteCreation;
  };
  const onlyDecision = () => {
    expect(decisions).toHaveLength(1);
    return decisions[0] as NoteUpdateDecision;
  };
  const onlyPublication = () => {
    expect(publications).toHaveLength(1);
    return publications[0] as NotePublishDecision;
  };
  /** ただ 1 つの決定。読める人が増えるなら、先に 1 度、書かずに抜けて秘密情報を調べる */
  const onlyAccessChange = () => {
    if (accessChanges.length === 2) expect(accessChanges.shift()).toEqual({ kind: 'secrets' });
    expect(accessChanges).toHaveLength(1);
    return accessChanges[0] as NoteAccessDecision;
  };
  return {
    deps,
    created,
    stored,
    drafts,
    publications,
    renders: () => renders,
    scans,
    onlyPublication,
    attachmentWriters,
    lockedRows,
    listed,
    closed,
    listQueries,
    tagQueries,
    tagCounts,
    ownTags,
    authorQueries,
    authorCounts,
    writers,
    resolveQueries,
    resolvable,
    linkable,
    backlinkQueries,
    backlinks,
    commentSettings,
    previewQueries,
    previews,
    sharers,
    trashQueries,
    trashedBodies,
    bodyReads,
    trashed,
    draftQueries,
    draftPage,
    taskQueries,
    taskPage,
    statusChanges,
    summaries,
    purges,
    purgedCount,
    notePurges,
    revisions,
    shared,
    onlyCreation,
    decisions,
    onlyDecision,
    onlyAccessChange,
  };
}

const input = (
  over: Partial<{
    title: string;
    tags: string[];
    emoji: string | null;
    aiGenerated: boolean;
    body: string;
  }> = {},
) => ({
  title: '',
  tags: [],
  emoji: null,
  body: '',
  visibility: 'public' as const,
  ...over,
});

describe('resolversFor', () => {
  it('ファイルの種類と縦横は、書く人がアップロードしたものだけを答える（ほかの人のファイルのものを知らせない）', async () => {
    const { deps } = setup();
    expect(await resolversFor(deps, 'u-owner').files(['f-owner'])).toEqual([ownFile]);
    expect(await resolversFor(deps, 'u-other').files(['f-owner'])).toEqual([]);
  });
});

describe('createNote', () => {
  it('タイトルも本文も空なら、版もセッションもない空のノートとして保存する', async () => {
    const { deps, onlyCreation } = setup();
    await createNote(deps, human, input(), null);
    expect(onlyCreation()).toMatchObject({
      ownerId: 'u-owner',
      authorType: 'human',
      title: '',
      body: '',
      visibility: 'public',
      at,
      history: { kind: 'empty' },
      events: [],
    });
  });

  it('人が中身を書いて作ると、編集セッションを開き、版はまだ作らない', async () => {
    for (const written of [
      { title: '題だけ' },
      { tags: ['タグだけ'] },
      { emoji: '📘' },
      { aiGenerated: true },
      { body: '本文だけ' },
    ]) {
      const { deps, onlyCreation } = setup();
      await createNote(deps, human, { ...input(written), visibility: 'private' }, null);
      expect(onlyCreation()).toMatchObject({
        authorType: 'human',
        visibility: 'private',
        at,
        history: { kind: 'session' },
        events: [],
      });
    }
  });

  it('本文を HTML に変換しない。公開するときに作る', async () => {
    for (const viewer of [human, agent]) {
      const { deps, onlyCreation, renders } = setup();
      await createNote(deps, viewer, input({ title: '題', body: '本文' }), null);
      expect(onlyCreation()).not.toHaveProperty('renderedHtml');
      expect(renders()).toBe(0);
    }
  });

  it('タグは書いた表記のまま（全角と半角、空白だけをそろえる）、同じタグは最初の表記だけを付けた順に下書きに付ける。本文の # はタグにしない', async () => {
    const { deps, onlyCreation } = setup();
    await createNote(
      deps,
      human,
      input({
        tags: ['設計', 'ＡＰＩ', 'api', ' GitHub  Copilot ', 'C++', 'github copilot'],
        emoji: null,
        body: '#本文の見出しではない #a',
      }),
      null,
    );
    expect(onlyCreation()).toMatchObject({
      tags: ['設計', 'API', 'GitHub Copilot', 'C++'],
      body: '#本文の見出しではない #a',
    });
  });

  it('絵文字はそのまま下書きに付ける', async () => {
    const { deps, onlyCreation } = setup();
    await createNote(deps, human, input({ emoji: '📘' }), null);
    expect(onlyCreation()).toMatchObject({ emoji: '📘', history: { kind: 'session' } });
  });

  it('AI 生成の印は、省けば、画面から作ってもトークンで作っても付けない', async () => {
    for (const viewer of [human, agent]) {
      const { deps, onlyCreation } = setup();
      await createNote(deps, viewer, input({ body: '本文' }), null);
      expect(onlyCreation().aiGenerated).toBe(false);
    }
  });

  it('AI 生成の印を送れば、画面からでもトークンからでもその値にする', async () => {
    for (const viewer of [human, agent]) {
      for (const aiGenerated of [true, false]) {
        const { deps, onlyCreation } = setup();
        await createNote(deps, viewer, input({ body: '本文', aiGenerated }), null);
        expect(onlyCreation().aiGenerated).toBe(aiGenerated);
      }
    }
  });

  it('AI（トークン経由）が中身を書いて作ると、セッションを開かずに版 1 を AI の版として作る', async () => {
    const { deps, onlyCreation } = setup();
    await createNote(deps, agent, input({ title: 'AI のメモ', body: 'あいう\nえお' }), null);
    const c = onlyCreation();
    expect(c.authorType).toBe('agent');
    expect(c.history).toEqual({
      kind: 'revision',
      revision: {
        id: expect.any(String),
        number: 1,
        authorId: 'u-owner',
        authorType: 'agent',
        tokenId: 't-1',
        startedAt: at,
        endedAt: at,
        // 新規ノートなので、本文の文字（空白を除く）がすべて追加になる
        charsAdded: 5,
        charsRemoved: 0,
        trigger: 'agent',
        agentRevision: 1,
      },
    });
  });

  it('AI の版ができたことを、版の ID を添えたイベントで知らせる', async () => {
    const { deps, onlyCreation } = setup();
    await createNote(deps, agent, input({ body: '本文' }), null);
    const c = onlyCreation();
    if (c.history.kind !== 'revision') throw new Error('版ができていない');
    expect(c.history.revision.id).not.toBe(c.id);
    expect(c.events).toEqual([
      {
        type: 'note.revision_created',
        noteId: c.id,
        revisionId: c.history.revision.id,
      },
    ]);
  });

  it('AI でもタイトルも本文も空なら、版を作らない', async () => {
    const { deps, onlyCreation } = setup();
    await createNote(deps, agent, input(), null);
    expect(onlyCreation()).toMatchObject({
      authorType: 'agent',
      history: { kind: 'empty' },
      events: [],
    });
  });

  it('リポジトリが作ったのと同じトランザクションで読んだ下書きを返し、あとから読み直さない', async () => {
    const { deps, onlyCreation, drafts } = setup();
    const create = deps.notes.create;
    // 作ったあとに、ほかの画面が書き換えた
    deps.notes.create = async (c) => {
      const result = await create(c);
      drafts.set(c.id, draft({ id: c.id, body: 'B', version: 1 }));
      return result;
    };
    const result = await createNote(deps, human, input({ body: '本文' }), null);
    expect(result).toEqual({ kind: 'created', draft: draft({ id: onlyCreation().id }) });
  });

  it('Idempotency-Key を、作るノートとともにリポジトリへ渡す。付いていなければ null', async () => {
    for (const idempotency of [{ key: 'k-1', fingerprint: 'fp-1' }, null]) {
      const { deps, onlyCreation } = setup();
      await createNote(deps, agent, input({ body: '本文' }), idempotency);
      expect(onlyCreation().idempotency).toEqual(idempotency);
    }
  });

  describe('同じ人が同じ Idempotency-Key ですでにノートを作っていたとき', () => {
    /** リポジトリが、同じ key を持つ先のノート n-first（指紋 fp-first、いまの下書きは existing）を見つけて、何も書かない */
    const withExisting = (over: Partial<NoteDraft> = {}, trashed = false) => {
      const s = setup();
      const existing = draft({
        id: 'n-first',
        title: '手順',
        tags: ['ops'],
        emoji: null,
        aiGenerated: false,
        body: '本文',
        version: 2,
        ...over,
      });
      s.deps.notes.create = async () => ({
        kind: 'exists',
        fingerprint: 'fp-first',
        draft: existing,
        trashed,
      });
      return { ...s, existing };
    };
    const key = { key: 'k-1', fingerprint: 'fp-first' };
    const sent = input({ title: '手順', tags: ['ops'], body: '本文' });

    it('中身の指紋が同じで、下書きが送った中身のままなら、新しく作らずに先のノートの下書きを返す', async () => {
      const { deps, existing } = withExisting();
      expect(await createNote(deps, agent, sent, key)).toEqual({
        kind: 'created',
        draft: existing,
      });
    });

    it('タグは表記をそろえてから比べる', async () => {
      const { deps, existing } = withExisting({ tags: ['API'] });
      const result = await createNote(
        deps,
        agent,
        input({ ...sent, tags: ['ＡＰＩ', 'api'] }),
        key,
      );
      expect(result).toEqual({ kind: 'created', draft: existing });
    });

    it.each<[string, Partial<NoteDraft>]>([
      ['題', { title: '書き換えた題' }],
      ['タグ', { tags: ['設計'] }],
      ['タグの表記', { tags: ['Ops'] }],
      ['絵文字', { emoji: '📝' }],
      ['AI 生成の印', { aiGenerated: true }],
      ['本文', { body: 'B' }],
    ])(
      '作ったあとに%sが書き換わっていれば、作成の結果として返さず changed でいまの下書きを返す',
      async (_, over) => {
        const { deps, existing } = withExisting(over);
        expect(await createNote(deps, agent, sent, key)).toEqual({
          kind: 'changed',
          current: existing,
        });
      },
    );

    it('先のノートがゴミ箱にあれば、書き換わっていても trashed でその ID を返す', async () => {
      const { deps } = withExisting({ body: 'B' }, true);
      expect(await createNote(deps, agent, sent, key)).toEqual({ kind: 'trashed', id: 'n-first' });
    });

    it('中身の指紋が違えば key_reused を返す', async () => {
      const { deps } = withExisting();
      const result = await createNote(deps, agent, input({ body: '別の本文' }), {
        key: 'k-1',
        fingerprint: 'fp-other',
      });
      expect(result).toEqual({ kind: 'key_reused' });
    });
  });
});

describe('getNote', () => {
  const withNote = (n: Note) => {
    const s = setup();
    s.stored.set(n.id, n);
    return s;
  };

  it('見つからなければ null を返す', async () => {
    const { deps } = setup();
    expect(await getNote(deps, human, 'missing')).toBeNull();
  });

  it('公開ノートは誰でも読める', async () => {
    const n = note();
    expect(await getNote(withNote(n).deps, other, n.id)).toEqual(n);
  });

  it('読む権限がなければ、見つからないときと同じく null を返す', async () => {
    const privateNote = note({ visibility: 'private' });
    expect(await getNote(withNote(privateNote).deps, other, privateNote.id)).toBeNull();
    const trashed = note({ deletedAt: at });
    expect(await getNote(withNote(trashed).deps, other, trashed.id)).toBeNull();
  });

  it('ゴミ箱のノートは、本人にも見つからないときと同じく null を返す', async () => {
    const trashed = note({ deletedAt: at });
    for (const viewer of [human, agent]) {
      expect(await getNote(withNote(trashed).deps, viewer, trashed.id)).toBeNull();
    }
  });

  it('本人は自分の非公開ノートを読める', async () => {
    const n = note({ visibility: 'private' });
    expect(await getNote(withNote(n).deps, human, n.id)).toEqual(n);
  });

  it('管理者でも、他人の非公開ノートはここからは読めない（画面からもトークン経由でも）', async () => {
    const n = note({ visibility: 'private' });
    expect(await getNote(withNote(n).deps, admin, n.id)).toBeNull();
    expect(await getNote(withNote(n).deps, adminToken, n.id)).toBeNull();
  });
});

describe('getDraft', () => {
  const withDraft = (d: NoteDraft) => {
    const s = setup();
    s.drafts.set(d.id, d);
    return s.deps;
  };

  it('本人には、公開範囲によらず下書きを返す', async () => {
    for (const visibility of ['public', 'private'] as const) {
      const d = draft({ visibility });
      expect(await getDraft(withDraft(d), human, d.id)).toEqual(d);
      expect(await getDraft(withDraft(d), agent, d.id)).toEqual(d);
    }
  });

  it('本人以外には、公開ノートでも管理者でも、見つからないときと同じく null を返す', async () => {
    const d = draft();
    for (const viewer of [other, admin, adminToken]) {
      expect(await getDraft(withDraft(d), viewer, d.id)).toBeNull();
    }
    expect(await getDraft(setup().deps, human, 'missing')).toBeNull();
  });

  it('ゴミ箱のノートの下書きは、本人にも見つからないときと同じく null を返す', async () => {
    const d = draft({ deletedAt: at });
    for (const viewer of [human, agent]) {
      expect(await getDraft(withDraft(d), viewer, d.id)).toBeNull();
    }
  });
});

describe('getPublicNote', () => {
  const withNote = (n: Note) => {
    const s = setup();
    s.stored.set(n.id, n);
    return s.deps;
  };

  it('公開ノートだけを返し、非公開・ゴミ箱・見つからないノートは null', async () => {
    const n = note();
    expect(await getPublicNote(withNote(n), n.id)).toEqual(n);
    expect(await getPublicNote(withNote(note({ visibility: 'private' })), n.id)).toBeNull();
    expect(await getPublicNote(withNote(note({ deletedAt: at })), n.id)).toBeNull();
    expect(await getPublicNote(setup().deps, 'missing')).toBeNull();
  });
});

describe('listNotes', () => {
  it('リポジトリには、読む人として viewer のユーザー ID を絞り込みと一緒に渡す。管理者でもトークンでも同じ', async () => {
    const { deps, listQueries } = setup();
    const filter = {
      ownerHandle: 'owner',
      tag: '設計',
      updatedSince: at,
      after: { updatedAt: at, id: 'n-1' },
      limit: 20,
    };
    for (const viewer of [human, agent, admin, adminToken]) {
      await listNotes(deps, viewer, filter);
    }
    expect(listQueries).toEqual([
      { ...filter, readableBy: 'u-owner' },
      { ...filter, readableBy: 'u-owner' },
      { ...filter, readableBy: 'u-admin' },
      { ...filter, readableBy: 'u-admin' },
    ]);
  });

  it('タグの絞り込みは、公開のときと同じく表記をそろえてから渡す', async () => {
    const { deps, listQueries } = setup();
    await listNotes(deps, human, { tag: 'ＡＰＩ', limit: 20 });
    expect(listQueries).toEqual([{ tag: tagKey('api'), limit: 20, readableBy: 'u-owner' }]);
  });
});

describe('listDrafts', () => {
  it('リポジトリに持ち主として viewer のユーザー ID と位置・件数を渡し、その下書きと続きの位置を返す。管理者でも自分のものだけ', async () => {
    for (const viewer of [human, agent, admin]) {
      const { deps, draftQueries, draftPage } = setup();
      const after = { updatedAt: at, id: 'n-0' };
      draftPage.drafts.push(listed({ id: 'n-1', title: '手順書' }));
      draftPage.next = { updatedAt: at, id: 'n-1' };
      expect(await listDrafts(deps, viewer, { after, limit: 5 })).toEqual({
        items: [{ draft: draftPage.drafts[0], provisionalTitle: null, excerpt: null }],
        next: draftPage.next,
      });
      expect(draftQueries).toEqual([{ userId: viewer.userId, after, limit: 5 }]);
    }
  });

  it('題のない下書きにだけ、本文から作った仮見出しを付ける', async () => {
    const { deps, draftPage } = setup();
    draftPage.drafts.push(
      listed({ id: 'n-1', title: '手順書', body: '# 本文の見出し' }),
      listed({ id: 'n-2', title: '', body: '```sh\nls\n```\n# 今日のメモ\n続き' }),
      listed({ id: 'n-3', title: '  ', body: 'メモ' }),
    );
    const { items } = await listDrafts(deps, human, { limit: 20 });
    expect(items.map((item) => item.provisionalTitle)).toEqual([null, '今日のメモ', 'メモ']);
  });

  it('題のない下書きでも、本文が空かコードだけなら仮見出しは null（画面は日時で見分ける）', async () => {
    const { deps, draftPage } = setup();
    draftPage.drafts.push(
      listed({ id: 'n-1', title: '', body: '' }),
      listed({ id: 'n-2', title: '', body: '```\nSELECT 1;\n```' }),
    );
    const { items } = await listDrafts(deps, human, { limit: 20 });
    expect(items.map((item) => item.provisionalTitle)).toEqual([null, null]);
  });

  it('題のない下書きでも、本文に秘密情報のおそれがあるか調べきれなければ、仮見出しは null', async () => {
    const { deps, draftPage } = setup();
    draftPage.drafts.push(
      listed({ id: 'n-1', title: '', body: '接続のメモ\nSECRET=abcd' }),
      listed({ id: 'n-2', title: '', body: '長いメモ TOO_LONG' }),
    );
    const { items } = await listDrafts(deps, human, { limit: 20 });
    expect(items.map((item) => item.provisionalTitle)).toEqual([null, null]);
  });

  it('探す語があれば、リポジトリに渡し、下書きの一致したところの抜粋を付ける。秘密情報のおそれがあれば抜粋は null', async () => {
    const { deps, draftQueries, draftPage } = setup();
    draftPage.drafts.push(
      listed({ id: 'n-1', title: '定例', body: 'アルパカ計画の予算' }),
      listed({ id: 'n-2', title: 'アルパカ', body: 'SECRET=abcd アルパカ' }),
    );
    const { items } = await listDrafts(deps, human, { terms: ['アルパカ'], limit: 20 });
    expect(items.map((item) => item.excerpt)).toEqual(['アルパカ計画の予算', null]);
    expect(draftQueries).toEqual([{ userId: human.userId, terms: ['アルパカ'], limit: 20 }]);
  });

  it('検査に失敗したら、本文の断片を付けた一覧を返さず、失敗として伝える', async () => {
    const { deps, draftPage } = setup();
    draftPage.drafts.push(listed({ id: 'n-1', title: '', body: 'メモ' }));
    deps.secrets.scan = async () => {
      throw new Error('検査のスレッドが落ちた');
    };
    await expect(listDrafts(deps, human, { limit: 20 })).rejects.toThrow();
  });
});

describe('setNoteStatus', () => {
  it('持ち主として viewer のユーザー ID と、いまの時刻を渡す。変えられなければ、管理者でも not_found', async () => {
    for (const viewer of [human, admin]) {
      const { deps, statusChanges } = setup();
      const change = { status: 'outdated' } as const;
      expect(await setNoteStatus(deps, viewer, 'n-1', change)).toEqual(
        viewer.userId === 'u-owner'
          ? { kind: 'changed', status: 'outdated', successor: null }
          : { kind: 'not_found' },
      );
      expect(statusChanges).toEqual([{ id: 'n-1', ownerId: viewer.userId, change, at }]);
    }
  });

  it('新しいノートに選べるのは、読めて公開したことのあるほかのノートだけ。選べなければ何も変えない', async () => {
    const { deps, statusChanges, summaries } = setup();
    const chosen = note({ id: 'n-2', title: '新しい手順' });
    summaries.push(chosen, note({ id: 'n-1' }), { ...note({ id: 'n-draft' }), published: false });
    const choose = (successorId: string) =>
      setNoteStatus(deps, human, 'n-1', { status: 'outdated', successorId });
    for (const id of ['n-1', 'n-draft', 'n-unreadable']) {
      expect(await choose(id)).toEqual({ kind: 'successor_unavailable' });
    }
    expect(statusChanges).toEqual([]);
    expect(await choose('n-2')).toEqual({
      kind: 'changed',
      status: 'outdated',
      successor: { id: chosen.id, title: chosen.title, status: chosen.status },
    });
  });

  it('選んだものを保存した直後に相手が読めなくなっても、選んだものを返す', async () => {
    const { deps, summaries } = setup();
    const chosen = note({ id: 'n-2', title: '新しい手順' });
    summaries.push(chosen);
    const save = deps.notes.setStatus.bind(deps.notes);
    deps.notes.setStatus = async (...args) => {
      const state = await save(...args);
      summaries.length = 0;
      return state;
    };
    expect(
      await setNoteStatus(deps, human, 'n-1', { status: 'outdated', successorId: 'n-2' }),
    ).toEqual({
      kind: 'changed',
      status: 'outdated',
      successor: { id: chosen.id, title: chosen.title, status: chosen.status },
    });
  });
});

describe('setAcceptsComments', () => {
  it('持ち主として viewer のユーザー ID を渡し、変えたあとの値を返す。変えられなければ、管理者でも null', async () => {
    const { deps, commentSettings } = setup();
    expect(await setAcceptsComments(deps, human, 'n-1', false)).toEqual({ acceptsComments: false });
    expect(await setAcceptsComments(deps, admin, 'n-1', false)).toBeNull();
    expect(commentSettings).toEqual([
      { id: 'n-1', ownerId: human.userId, acceptsComments: false },
      { id: 'n-1', ownerId: admin.userId, acceptsComments: false },
    ]);
  });
});

describe('listOwnNotes', () => {
  it('持ち主として viewer のユーザー ID と、表記をそろえたタグを渡し、題のないノートには仮見出しと次の行を付ける。管理者でも自分のものだけ', async () => {
    for (const viewer of [human, admin]) {
      const { deps, draftQueries, draftPage } = setup();
      draftPage.drafts.push(
        listed({ id: 'n-1', title: '手順書', body: '# 準備' }),
        listed({ id: 'n-2', title: '', body: '今日のメモ\n予算の話' }),
      );
      const { items } = await listOwnNotes(deps, viewer, { state: 'all', tag: 'ＡＰＩ', limit: 5 });
      expect(items.map((i) => [i.provisionalTitle, i.opening])).toEqual([
        [null, '準備'],
        ['今日のメモ', '予算の話'],
      ]);
      expect(draftQueries).toEqual([
        { userId: viewer.userId, state: 'all', tag: tagKey('api'), limit: 5, pinnedFirst: true },
      ]);
    }
  });

  it('terms で探すと、一致したところの抜粋を付ける。探していなければ null', async () => {
    const { deps, draftQueries, draftPage } = setup();
    draftPage.drafts.push(listed({ id: 'n-1', title: '手順書', body: '準備\n\n予算の話' }));
    const terms = ['予算'];
    const { items } = await listOwnNotes(deps, human, { state: 'all', terms, limit: 5 });
    expect(items.map((i) => [i.opening, i.excerpt])).toEqual([
      ['準備 予算の話', expect.stringContaining('予算の話')],
    ]);
    expect(draftQueries).toMatchObject([{ terms }]);
    const all = await listOwnNotes(deps, human, { state: 'all', limit: 5 });
    expect(all.items.map((i) => i.excerpt)).toEqual([null]);
  });

  it('本文に秘密情報のおそれがあるか調べきれなければ、仮見出しも書き出しも抜粋も null', async () => {
    const { deps, draftPage } = setup();
    draftPage.drafts.push(
      listed({ id: 'n-1', title: '接続', body: 'メモ SECRET=abcd' }),
      listed({ id: 'n-2', title: '', body: '長いメモ TOO_LONG\n続き' }),
    );
    const { items } = await listOwnNotes(deps, human, { state: 'all', terms: ['メモ'], limit: 5 });
    expect(items.map((i) => [i.provisionalTitle, i.opening, i.excerpt])).toEqual([
      [null, null, null],
      [null, null, null],
    ]);
  });

  it('共同編集のノートには持ち主を添え、持ち主が留めたことは並びにも応答にも出さない', async () => {
    const { deps, draftQueries, draftPage } = setup();
    draftPage.drafts.push(
      listed({ id: 'n-1', ownerId: 'u-bob', pinned: true }),
      listed({ id: 'n-2', ownerId: 'u-bob' }),
    );
    const { items } = await listOwnNotes(deps, human, { state: 'co_editing', limit: 5 });
    const bob = { id: 'u-bob', handle: 'u-bob', displayName: 'u-bob', disabled: false };
    expect(items.map((i) => [i.owner, i.draft.pinned])).toEqual([
      [bob, false],
      [bob, false],
    ]);
    expect(draftQueries).toEqual([
      { userId: human.userId, state: 'co_editing', limit: 5, pinnedFirst: false },
    ]);
  });
});

describe('listOpenTasks', () => {
  const taskNote = (note: Partial<TaskNote>): TaskNote => ({
    id: 'n-1',
    owner: { id: 'u-owner', handle: 'owner', displayName: '持ち主', disabled: false },
    title: '題',
    tags: [],
    body: '',
    version: 1,
    published: false,
    updatedAt: new Date(0),
    ...note,
  });
  it('自分のノートのうち済んでいないタスクのあるものを、公開したかによらず返す。管理者でも自分のものだけ', async () => {
    for (const viewer of [human, admin]) {
      const owner = { id: viewer.userId, handle: 'x', displayName: 'x', disabled: false };
      const { deps, taskQueries, taskPage } = setup();
      taskPage.notes.push(
        taskNote({ owner, id: 'n-1', title: '定例', body: '- [ ] 予算\n- [x] 日程\n- [ ] 会場' }),
        taskNote({ owner, id: 'n-2', title: '記法', body: '```\n- [ ] 例\n```' }),
        taskNote({ owner, id: 'n-3', title: '', body: '買い物\n- [ ] 牛乳' }),
      );
      const { items } = await listOpenTasks(deps, viewer, {
        exceptTag: 'ひな形',
        handlesIn: () => [],
        limit: 5,
      });
      expect(items.map((i) => [i.note.id, i.provisionalTitle, i.tasks])).toEqual([
        [
          'n-1',
          null,
          [
            { text: '予算', line: 1 },
            { text: '会場', line: 3 },
          ],
        ],
        ['n-3', '買い物', [{ text: '牛乳', line: 2 }]],
      ]);
      expect(taskQueries).toEqual([{ userId: viewer.userId, assigned: true, limit: 5 }]);
    }
  });

  it('担当で絞るときは、絞ったあとで上限まで出す。ほかの担当が上限を超えて前に並んでいても、自分の担当が出る', async () => {
    const { deps, taskPage } = setup();
    const call = (body: string, assignee: 'me' | 'others') => {
      taskPage.notes.splice(0, 1, taskNote({ body }));
      return listOpenTasks(deps, human, {
        exceptTag: 'ひな形',
        assignee,
        handlesIn: (text) => (text.includes('@自分') ? ['me'] : []),
        limit: 5,
      });
    };
    deps.users.findActiveByHandles = async () => [
      { userId: human.userId, handle: 'me', displayName: '自分' },
    ];
    const many = '- [ ] 点検\n'.repeat(OPEN_TASKS_MAX + 1);
    const [last] = (await call(`${many}- [ ] @自分 集計`, 'me')).items;
    expect(last?.tasks).toEqual([{ text: '@自分 集計', line: OPEN_TASKS_MAX + 2 }]);
    expect(last?.moreTasks).toBe(false);
    const mine = '- [ ] @自分 点検\n'.repeat(OPEN_TASKS_MAX + 1);
    const [over] = (await call(mine, 'me')).items;
    expect(over?.tasks).toHaveLength(OPEN_TASKS_MAX);
    expect(over?.moreTasks).toBe(true);
  });

  it('短いノートなら、数が多くても 2 回で読む。長いノートが続けば、読む数を増やさない', async () => {
    const limitsOf = async (length: number) => {
      const { deps } = setup();
      const all = Array.from({ length: 100 }, (_, i) =>
        taskNote({ id: `n-${i}`, body: `- [ ] 点検\n\n${'あ'.repeat(length)}` }),
      );
      const limits: number[] = [];
      deps.notes.listTaskNotes = async ({ after, limit }) => {
        limits.push(limit);
        const from = after === undefined ? 0 : all.findIndex((d) => d.id === after.id) + 1;
        const notes = all.slice(from, from + limit);
        const last = notes.at(-1);
        return {
          notes,
          next: last && last !== all.at(-1) ? { id: last.id, updatedAt: last.updatedAt } : null,
        };
      };
      const { items } = await listOpenTasks(deps, human, {
        exceptTag: 'ひな形',
        handlesIn: () => [],
        limit: 100,
      });
      return { limits, read: items.length };
    };
    expect(await limitsOf(100)).toEqual({ limits: [5, 95], read: 100 });
    expect(await limitsOf(150_000)).toEqual({ limits: [5, 2], read: 7 });
  });

  it('ひな形（タグ「ひな形」のノート）のタスクは、やることではないので返さない', async () => {
    const { deps, taskPage } = setup();
    taskPage.notes.push(
      taskNote({ id: 'n-1', title: '日報', body: '- [ ] 勤怠を入れる', tags: ['ひな形'] }),
      taskNote({ id: 'n-2', title: '12/22', body: '- [ ] 勤怠を入れる', tags: ['日報'] }),
    );
    const { items } = await listOpenTasks(deps, human, {
      exceptTag: 'ひな形',
      handlesIn: () => [],
      limit: 5,
    });
    expect(items.map((i) => i.note.id)).toEqual(['n-2']);
  });

  it('本文に秘密情報のおそれがあるか調べきれなければ、タスクがあることだけを返し、文は出さない', async () => {
    const { deps, taskPage } = setup();
    taskPage.notes.push(
      taskNote({ id: 'n-1', title: '接続', body: '- [ ] 替える SECRET=abcd' }),
      taskNote({ id: 'n-2', title: '', body: 'TOO_LONG\n- [ ] 続き' }),
      // 件数が上限を超えることも、本文から分かることなので返さない
      taskNote({
        id: 'n-3',
        title: '',
        body: `SECRET=abcd\n${'- [ ] 多い\n'.repeat(OPEN_TASKS_MAX + 1)}`,
      }),
    );
    const { items } = await listOpenTasks(deps, human, {
      exceptTag: 'ひな形',
      handlesIn: () => [],
      limit: 5,
    });
    expect(items.map((i) => [i.note.id, i.provisionalTitle, i.tasks, i.moreTasks])).toEqual([
      ['n-1', null, null, false],
      ['n-2', null, null, false],
      ['n-3', null, null, false],
    ]);
  });
});

describe('listTags', () => {
  it('リポジトリには、読む人として viewer のユーザー ID を渡す。管理者でもトークンでも同じ', async () => {
    const { deps, tagQueries } = setup();
    for (const viewer of [human, agent, admin, adminToken]) await listTags(deps, viewer);
    expect(tagQueries.map((q) => q.readableBy)).toEqual([
      'u-owner',
      'u-owner',
      'u-admin',
      'u-admin',
    ]);
  });

  it('ノートの数の多い順に、同じ数なら名前の順に並べる', async () => {
    const { deps, tagCounts } = setup();
    tagCounts.push(
      { ...tagOf('設計'), count: 1 },
      { ...tagOf('db'), count: 3 },
      { ...tagOf('Web'), count: 1 },
      { ...tagOf('api'), count: 1 },
    );
    expect(await listTags(deps, human)).toEqual([
      { name: 'db', count: 3 },
      { name: 'api', count: 1 },
      { name: 'Web', count: 1 },
      { name: '設計', count: 1 },
    ]);
  });

  it('表記の違うタグは 1 つに足し合わせ、いちばん多い表記で返す。同じ数なら、返ってきた順によらず文字コードの順で先のもの', async () => {
    const { deps, tagCounts } = setup();
    const counted = [
      { ...tagOf('llm'), count: 1 },
      { ...tagOf('LLM'), count: 2 },
      { ...tagOf('github copilot'), count: 1 },
      { ...tagOf('GitHub Copilot'), count: 1 },
    ];
    for (const counts of [counted, counted.toReversed()]) {
      tagCounts.splice(0, tagCounts.length, ...counts);
      expect(await listTags(deps, human)).toEqual([
        { name: 'LLM', count: 3 },
        { name: 'GitHub Copilot', count: 2 },
      ]);
    }
  });

  it('1 人のタグの一覧も、数はその人のノートで数え、表記は全体の一覧と同じにする', async () => {
    const { deps, tagCounts } = setup();
    tagCounts.push(
      { ...tagOf('llm'), count: 2, author: 'sato' },
      { ...tagOf('LLM'), count: 5, author: 'suzuki' },
    );
    expect(await listTags(deps, human, 'sato')).toEqual([{ name: 'LLM', count: 2 }]);
  });
});

describe('countOwnNotes', () => {
  it('タグの表記は、読める公開済みのノートにあればそこでいちばん多いもの、なければ自分の下書きでいちばん多いもの', async () => {
    const { deps, tagCounts, ownTags } = setup();
    ownTags.push(
      { ...tagOf('llm'), count: 2 },
      { ...tagOf('memo'), count: 1 },
      { ...tagOf('Memo'), count: 2 },
    );
    tagCounts.push({ ...tagOf('LLM'), count: 1 });
    expect((await countOwnNotes(deps, human)).tags).toEqual([
      { name: 'Memo', count: 3 },
      { name: 'LLM', count: 2 },
    ]);
  });
});

describe('listAuthors', () => {
  it('探す文字は全角と半角をそろえて英字を小文字にし、先頭の @ を除いてから、読む人の ID と一緒にリポジトリに渡す', async () => {
    const { deps, authorQueries } = setup();
    await listAuthors(deps, human, { q: '＠Ｓａｔｏ', limit: 5 });
    await listAuthors(deps, human, { q: '佐藤 Miki', limit: 10 });
    expect(authorQueries).toEqual([
      { text: 'sato', readableBy: 'u-owner', limit: 5, exact: false },
      { text: '佐藤 miki', readableBy: 'u-owner', limit: 10, exact: false },
    ]);
  });

  it('管理者でもトークンでも、読む人として viewer のユーザー ID を渡す（他人の非公開ノートを数えさせない）', async () => {
    const { deps, authorQueries } = setup();
    for (const viewer of [agent, admin, adminToken])
      await listAuthors(deps, viewer, { q: 'a', limit: 5 });
    expect(authorQueries.map((query) => query.readableBy)).toEqual([
      'u-owner',
      'u-admin',
      'u-admin',
    ]);
  });

  it('@ だけ（全角も）なら、探す文字がないのでリポジトリに尋ねず、だれも返さない', async () => {
    const { deps, authorQueries, authorCounts } = setup();
    authorCounts.push({
      id: 'u-sato',
      handle: 'sato-m',
      displayName: '佐藤 美紀',
      disabled: false,
      count: 2,
    });
    expect(await listAuthors(deps, human, { q: '@', limit: 5 })).toEqual([]);
    expect(await listAuthors(deps, human, { q: '＠', limit: 5 })).toEqual([]);
    expect(authorQueries).toEqual([]);
  });

  it('リポジトリが返した人を、その並びのまま返す', async () => {
    const { deps, authorCounts } = setup();
    const sato = { id: 'u-sato', handle: 'sato-m', displayName: '佐藤 美紀', disabled: false };
    authorCounts.push({ ...sato, count: 2 });
    expect(await listAuthors(deps, human, { q: '佐藤', limit: 5 })).toEqual([
      { ...sato, count: 2 },
    ]);
  });
});

describe('listBacklinks', () => {
  const withNote = (n: Note) => {
    const s = setup();
    s.stored.set(n.id, n);
    return s;
  };

  it('ノートを読めれば、リポジトリに読む人として viewer のユーザー ID を渡し、そのノートへリンクしているノートとリンクのまわりを返す', async () => {
    const n = note();
    const linking: Backlink = {
      note: note({ id: 'n-2', title: 'リンクしているノート' }),
      revision: 4,
      context: {
        heading: { text: '手順', anchor: '手順' },
        sentence: '保存済みのタイトル を読む。',
      },
    };
    for (const viewer of [human, agent, other, admin, adminToken]) {
      const { deps, backlinks, backlinkQueries } = withNote(n);
      backlinks.push(linking);
      expect(await listBacklinks(deps, viewer, n.id)).toEqual([linking]);
      expect(backlinkQueries).toEqual([{ targetId: n.id, readableBy: viewer.userId }]);
    }
  });

  it('ノートを読めなければ、GET /notes/{id} と同じく null を返す（見つからない、他人の非公開、管理者でも）', async () => {
    const privateNote = note({ visibility: 'private' });
    for (const viewer of [other, admin, adminToken]) {
      expect(await listBacklinks(withNote(privateNote).deps, viewer, privateNote.id)).toBeNull();
    }
    const trashed = note({ deletedAt: at });
    for (const viewer of [other, human]) {
      expect(await listBacklinks(withNote(trashed).deps, viewer, trashed.id)).toBeNull();
    }
    expect(await listBacklinks(setup().deps, human, 'missing')).toBeNull();
  });
});

describe('titleCandidates', () => {
  it('同名の候補はリポジトリの並びにかかわらず番号の小さい順に返す', async () => {
    const { deps } = setup();
    const title = '手順';
    deps.notes.findPublishedByTitles = async () =>
      [10, 2, 5].map((number) => ({
        note: note({ id: `n-${number}`, number, title }),
        revision: 1,
      }));
    expect(await titleCandidates(deps, human, [title])).toEqual([
      { id: 'n-2', number: 2, title },
      { id: 'n-5', number: 5, title },
      { id: 'n-10', number: 10, title },
    ]);
  });
});

describe('previewLinks', () => {
  const preview = (id: string): LinkPreview => ({
    note: note({ id, title: `${id} の題` }),
    excerpt: `${id} の書き出し`,
  });

  it('リポジトリに読む人として viewer のユーザー ID を渡し、読めたノートの下見を送った順に重複なく返す', async () => {
    for (const viewer of [human, agent, other, admin, adminToken]) {
      const { deps, previews, previewQueries } = setup();
      previews.push(preview('n-3'), preview('n-1'));
      expect(await previewLinks(deps, viewer, ['n-1', 'n-9', 'n-3', 'n-1'])).toEqual([
        preview('n-1'),
        preview('n-3'),
      ]);
      expect(previewQueries).toEqual([{ ids: ['n-1', 'n-9', 'n-3'], readableBy: viewer.userId }]);
    }
  });

  it('ノートを送らなければ、リポジトリを呼ばずに空を返す', async () => {
    const { deps, previewQueries } = setup();
    expect(await previewLinks(deps, human, [])).toEqual([]);
    expect(previewQueries).toEqual([]);
  });
});

describe('updateNote', () => {
  const sessionStartedAt = new Date('2026-11-26T09:00:00+09:00');
  /** 止まってから 10 分より長く経った、区切りのジョブがまだ閉じていないセッション */
  const lastEditedAt = new Date('2026-11-26T09:30:00+09:00');
  const session = { editorId: human.userId, startedAt: sessionStartedAt, lastEditedAt };

  /** ロックした行が row のノート n-1 を用意する */
  const withLocked = (row: NoteForUpdate | null) => {
    const s = setup();
    if (row !== null) {
      s.lockedRows.set('n-1', row);
      s.drafts.set('n-1', draft({ version: row.version }));
    }
    return s;
  };

  const writtenUpdate = (decision: NoteUpdateDecision) => {
    if (decision.kind !== 'write') throw new Error(`書いていない: ${decision.kind}`);
    return decision.update;
  };

  it('自動保存も AI の書き込みも、本文を HTML に変換しない。長い本文でも待たせない', async () => {
    for (const viewer of [human, agent]) {
      const { deps, onlyDecision, renders } = withLocked(locked());
      await updateNote(deps, viewer, 'n-1', 3, { body: '新しい本文 #a' });
      expect(writtenUpdate(onlyDecision())).not.toHaveProperty('renderedHtml');
      expect(renders()).toBe(0);
    }
  });

  it('ノートがないか読めなければ not_found で、何も書かない', async () => {
    const cases: [NoteForUpdate | null, Viewer][] = [
      [null, human],
      [locked({ visibility: 'private' }), other],
      [locked({ deletedAt: at }), other],
      // ゴミ箱のノートは、戻すまで本人にも見つからない
      [locked({ deletedAt: at }), human],
      [locked({ deletedAt: at }), agent],
      // 管理者が画面から他人の非公開ノートを読むのは別の入口に限るので、ここでは見つからない扱い
      [locked({ visibility: 'private' }), admin],
      // まだ公開していないノートは、あることも知らせない
      [locked(), other],
      [locked(), admin],
      [locked(), adminToken],
    ];
    for (const [row, viewer] of cases) {
      const { deps, onlyDecision } = withLocked(row);
      expect(await updateNote(deps, viewer, 'n-1', 3, { body: 'x' })).toEqual({
        kind: 'not_found',
      });
      expect(onlyDecision().kind).toBe('not_found');
    }
  });

  it('読めても持ち主でなければ forbidden で、何も書かない', async () => {
    for (const viewer of [other, admin, adminToken]) {
      const { deps, onlyDecision } = withLocked(lockedPublished());
      expect(await updateNote(deps, viewer, 'n-1', 3, { body: 'x' })).toEqual({
        kind: 'forbidden',
      });
      expect(onlyDecision().kind).toBe('forbidden');
    }
  });

  it('ロックした行のバージョン番号と食い違えば conflict で、最新の下書きを添え、何も書かない', async () => {
    for (const viewer of [human, agent]) {
      const { deps, drafts, onlyDecision } = withLocked(locked({ version: 4 }));
      expect(await updateNote(deps, viewer, 'n-1', 3, { body: 'x' })).toEqual({
        kind: 'conflict',
        current: drafts.get('n-1'),
      });
      expect(onlyDecision().kind).toBe('conflict');
    }
  });

  it('人の自動保存は、版を作らずに下書きを上書きしてバージョン番号を上げ、編集セッションを開く', async () => {
    const { deps, onlyDecision } = withLocked(locked());
    await updateNote(deps, human, 'n-1', 3, {
      title: '新しいタイトル',
      tags: ['設計'],
      body: '新しい本文 #a',
    });
    expect(writtenUpdate(onlyDecision())).toEqual({
      version: 4,
      title: '新しいタイトル',
      tags: ['設計'],
      emoji: null,
      aiGenerated: false,
      body: '新しい本文 #a',
      relations: [],
      filesWrittenBy: human.userId,
      at,
      history: { kind: 'autosave', session: { editorId: human.userId, startedAt: at } },
      events: [],
    });
  });

  it('人の自動保存は、開いているセッションを、止まってから時間が経っていてもそのまま続ける', async () => {
    const { deps, onlyDecision } = withLocked(locked({ session }));
    await updateNote(deps, human, 'n-1', 3, { body: '続き' });
    expect(writtenUpdate(onlyDecision())).toMatchObject({
      version: 4,
      // セッションを開いた人ではなく、いま書いた人
      filesWrittenBy: human.userId,
      at,
      history: {
        kind: 'autosave',
        session: { editorId: session.editorId, startedAt: sessionStartedAt },
      },
      events: [],
    });
  });

  it('送らなかった題・タグ・本文はそのまま', async () => {
    const before = {
      title: '前のタイトル',
      tags: ['前のタグ'],
      emoji: '📘',
      aiGenerated: true,
      body: '前の本文',
      relations: [relation],
    };
    for (const changes of [
      { title: '題だけ' },
      { tags: ['タグだけ'] },
      { emoji: '🧪' },
      { aiGenerated: false },
      { body: '本文だけ' },
    ]) {
      const { deps, onlyDecision } = withLocked(locked(before));
      await updateNote(deps, human, 'n-1', 3, changes);
      expect(writtenUpdate(onlyDecision())).toEqual(
        expect.objectContaining({ ...before, ...changes }),
      );
    }
  });

  it('タグは送った表記のまま（全角と半角、空白だけをそろえる）、同じタグは最初の表記だけを付けた順に置き換える。大文字と小文字だけの付け直しも、空にもできる', async () => {
    for (const [tags, written] of [
      [
        ['設計', 'ＡＰＩ', 'api', 'Api'],
        ['設計', 'API'],
      ],
      [['LLM'], ['LLM']],
      [[], []],
    ]) {
      const { deps, onlyDecision } = withLocked(locked({ tags: ['llm'] }));
      await updateNote(deps, agent, 'n-1', 3, { tags });
      expect(writtenUpdate(onlyDecision()).tags).toEqual(written);
    }
  });

  it('絵文字は送った絵文字に置き換え、null で外す', async () => {
    for (const emoji of ['🧪', null]) {
      const { deps, onlyDecision } = withLocked(locked({ emoji: '📘' }));
      await updateNote(deps, agent, 'n-1', 3, { emoji });
      expect(writtenUpdate(onlyDecision()).emoji).toBe(emoji);
    }
  });

  it('AI 生成の印は、省けば、画面からでもトークンからでも、本文をすべて書き直しても変えない', async () => {
    for (const viewer of [human, agent]) {
      for (const aiGenerated of [true, false]) {
        const { deps, onlyDecision } = withLocked(locked({ aiGenerated }));
        await updateNote(deps, viewer, 'n-1', 3, { body: 'すべて書き直した本文' });
        expect(writtenUpdate(onlyDecision()).aiGenerated).toBe(aiGenerated);
      }
    }
  });

  it('AI 生成の印を送れば、画面からでもトークンからでもその値にする', async () => {
    for (const viewer of [human, agent]) {
      for (const aiGenerated of [true, false]) {
        const { deps, onlyDecision } = withLocked(locked({ aiGenerated: !aiGenerated }));
        await updateNote(deps, viewer, 'n-1', 3, { aiGenerated, body: 'すべて書き直した本文' });
        expect(writtenUpdate(onlyDecision()).aiGenerated).toBe(aiGenerated);
      }
    }
  });

  it('AI の書き込みは、開いている人のセッションを書く前の内容で人の版として閉じてから、AI の版を作る。どちらも公開しない', async () => {
    const { deps, onlyDecision } = withLocked(
      locked({
        body: '人が書いた本文\n追記',
        session,
        latestRevision: {
          id: 'r-2',
          number: 2,
          body: '人が書いた本文',
          authorType: 'human',
          agentRevision: null,
        },
      }),
    );
    await updateNote(deps, agent, 'n-1', 3, { body: 'AI が直した本文' });
    const update = writtenUpdate(onlyDecision());
    expect(update).toMatchObject({ version: 4, body: 'AI が直した本文', at });
    expect(update.history).toEqual({
      kind: 'standalone',
      interrupted: {
        id: expect.any(String),
        number: 3,
        authorId: session.editorId,
        authorType: 'human',
        tokenId: null,
        startedAt: sessionStartedAt,
        endedAt: lastEditedAt,
        // 前の版と比べて「追記」の 2 文字が増えた
        charsAdded: 2,
        charsRemoved: 0,
        trigger: 'interrupted',
        agentRevision: null,
      },
      revision: {
        id: expect.any(String),
        number: 4,
        authorId: 'u-owner',
        authorType: 'agent',
        tokenId: 't-1',
        startedAt: at,
        endedAt: at,
        // 書く前の本文（人の版）と比べる。空白は数えない
        charsAdded: 8,
        charsRemoved: 9,
        trigger: 'agent',
        agentRevision: 4,
      },
    });
    if (update.history.kind !== 'standalone' || update.history.interrupted === null) {
      throw new Error('人の版がない');
    }
    expect(update.history.interrupted.id).not.toBe(update.history.revision.id);
    expect(update.events).toEqual([
      {
        type: 'note.revision_created',
        noteId: 'n-1',
        revisionId: update.history.interrupted.id,
      },
      {
        type: 'note.revision_created',
        noteId: 'n-1',
        revisionId: update.history.revision.id,
      },
    ]);
  });

  it('AI の書き込みは、開いているセッションがなければ、AI の版だけを最新の版の次の番号で作る', async () => {
    const { deps, onlyDecision } = withLocked(locked());
    await updateNote(deps, agent, 'n-1', 3, { body: '前の本文\n書き足し' });
    const update = writtenUpdate(onlyDecision());
    expect(update.history).toMatchObject({
      kind: 'standalone',
      interrupted: null,
      revision: { number: 3, authorType: 'agent', charsAdded: 4, charsRemoved: 0 },
    });
    expect(update.events).toHaveLength(1);
  });

  it('まだ版がないノートへの AI の書き込みは版 1 になる', async () => {
    const { deps, onlyDecision } = withLocked(
      locked({ title: '', body: '', latestRevision: null }),
    );
    await updateNote(deps, agent, 'n-1', 3, { body: 'あ'.repeat(100) });
    expect(writtenUpdate(onlyDecision())).toMatchObject({
      history: { interrupted: null, revision: { number: 1, charsAdded: 100 } },
    });
  });

  it('書いたのと同じトランザクションで読んだ下書きを返し、あとから読み直さない', async () => {
    const { deps, drafts } = withLocked(locked());
    const update = deps.notes.update;
    let written: NoteDraft | null = null;
    // 書いたあとに、ほかの画面が書き換えた
    deps.notes.update = async (id, decide) => {
      const result = await update(id, decide);
      written = result.draft;
      drafts.set(id, draft({ id, body: 'B', version: 9 }));
      return result;
    };
    const result = await updateNote(deps, agent, 'n-1', 3, { body: '新しい本文' });
    expect(written).toMatchObject({ version: 4 });
    expect(result).toEqual({ kind: 'updated', draft: written });
  });
});

describe('getDraftSections と editDraft', () => {
  const body = '## A\n\n一\n\n## B\n\n二\n';
  const withDraft = (text = body, row: Partial<NoteForUpdate> = {}) => {
    const s = setup();
    s.lockedRows.set('n-1', locked({ body: text, ...row }));
    s.drafts.set('n-1', draft({ body: text, version: 3 }));
    return s;
  };

  it('見出しは下書きから取り出し、heading があればその節を返す。読めない人には not_found', async () => {
    const { deps } = withDraft();
    const render = vi.spyOn(deps.markdown, 'render');
    const found = await getDraftSections(deps, human, 'n-1', 'B');
    // 重い変換は、頼んだ人ごとに順番を待つ
    expect(render.mock.calls.map(([, resolve]) => resolve.requestedBy)).toEqual([human.userId]);
    expect(found).toMatchObject({ kind: 'found', section: '## B\n\n二\n' });
    expect(await getDraftSections(deps, human, 'n-1', undefined)).toMatchObject({
      headings: [{ anchor: 'A' }, { anchor: 'B' }],
      section: null,
    });
    expect(await getDraftSections(deps, human, 'n-1', 'C')).toEqual({ kind: 'heading_not_found' });
    for (const viewer of [other, admin, adminToken]) {
      expect(await getDraftSections(deps, viewer, 'n-1', undefined)).toEqual({ kind: 'not_found' });
    }
    const complex = withDraft('TOO_COMPLEX');
    expect(await getDraftSections(complex.deps, human, 'n-1', undefined)).toEqual({
      kind: 'too_complex',
    });
  });

  it('決めた範囲だけを替えた本文を、updateNote と同じ形で 1 回だけ書く', async () => {
    for (const viewer of [human, agent]) {
      const { deps, onlyDecision } = withDraft();
      const whole = withDraft();
      const next = '## A\n\n一\n\n## B\n\n三\n';
      const result = await editDraft(deps, viewer, 'n-1', 3, {
        heading: 'B',
        oldText: '二',
        newText: '三',
      });
      await updateNote(whole.deps, viewer, 'n-1', 3, { body: next });
      const at = next.indexOf('三');
      expect(result).toMatchObject({ kind: 'updated', changed: { start: at, end: at + 1 } });
      // 版の ID だけは、作るたびに違う
      const withoutIds = (decision: NoteUpdateDecision) =>
        JSON.stringify(decision, (key, value) => (/^(id|revisionId)$/.test(key) ? '' : value));
      expect(withoutIds(onlyDecision())).toBe(withoutIds(whole.onlyDecision()));
    }
  });

  it('範囲が決まらないか、見出しを取り出せなければ、理由を返して何も書かない', async () => {
    const { deps, onlyDecision } = withDraft();
    expect(await editDraft(deps, human, 'n-1', 3, { heading: 'C', newText: '' })).toEqual({
      kind: 'heading_not_found',
    });
    expect(onlyDecision()).toEqual({ kind: 'unchanged' });
    const large = { oldText: '一', newText: 'あ'.repeat(400_000) };
    expect(await editDraft(deps, human, 'n-1', 3, large)).toEqual({ kind: 'body_too_large' });
    const complex = withDraft('TOO_COMPLEX 一');
    const edit = { oldText: '一', newText: '二' };
    expect(await editDraft(complex.deps, human, 'n-1', 3, { heading: 'A', ...edit })).toEqual({
      kind: 'too_complex',
    });
    // ほかの人が編集していれば、見出しを取り出せないことより先に、updateNote と同じく伝える
    const session = { editorId: 'u-other', startedAt: at, lastEditedAt: at };
    const busy = withDraft('TOO_COMPLEX 一', { session });
    expect(await editDraft(busy.deps, human, 'n-1', 3, { heading: 'A', ...edit })).toMatchObject({
      kind: 'being_edited',
    });
    // 見出しを使わなければ、変換できない本文でも直せる
    expect(await editDraft(complex.deps, human, 'n-1', 3, edit)).toMatchObject({ kind: 'updated' });
  });

  it('書けないか、編集中か、版が古ければ、範囲より先に updateNote と同じ理由で断る', async () => {
    const edit = { heading: 'C', newText: '' };
    const session = { editorId: 'u-other', startedAt: at, lastEditedAt: at };
    const shown = {
      id: 'r-2',
      number: 2,
      title: '',
      tags: [] as string[],
      emoji: null,
      aiGenerated: false,
      relations: [],
      body,
      authorType: 'human' as const,
    };
    const cases: [Viewer, number, Partial<NoteForUpdate>][] = [
      [other, 3, { visibility: 'private' }],
      [other, 3, { publishedRevision: shown }],
      [human, 2, {}],
      [agent, 3, { session }],
    ];
    for (const [viewer, version, row] of cases) {
      const { deps, onlyDecision } = withDraft(body, row);
      const result = await editDraft(deps, viewer, 'n-1', version, edit);
      const whole = withDraft(body, row);
      const refused = await updateNote(whole.deps, viewer, 'n-1', version, { body: '' });
      expect(result.kind).not.toBe('updated');
      expect(result).toEqual(refused);
      expect(onlyDecision()).toEqual(whole.onlyDecision());
    }
  });
});

describe('previewMarkdown', () => {
  it('送った本文を公開するときと同じ変換で HTML にし、内部リンクは見る人に読めるノートに解決する。何も書かない', async () => {
    const { deps, resolveQueries, resolvable, publications, created } = setup();
    resolvable.set('設計', 'n-2');
    const result = await previewMarkdown(
      deps,
      human,
      '[[設計]] と [[ない題]] と [同僚の設計](/notes/n-3) #a',
    );
    expect(result).toEqual({
      kind: 'rendered',
      html: '<p><a href="/notes/n-2">設計</a> と [[ない題]] と [同僚の設計](/notes/n-3) #a</p>',
      mentions: [],
    });
    expect(resolveQueries).toEqual([
      {
        refs: [
          { kind: 'title', title: '設計' },
          { kind: 'title', title: 'ない題' },
          { kind: 'id', id: 'n-3' },
        ],
        readableBy: 'u-owner',
      },
    ]);
    expect(publications).toEqual([]);
    expect(created).toEqual([]);
  });

  it('publicLinks なら、内部リンクはだれでも読めるノートだけに解決する', async () => {
    const { deps, resolveQueries } = setup();
    await previewMarkdown(deps, human, '[[設計]]', { publicLinks: true });
    expect(resolveQueries).toEqual([
      { refs: [{ kind: 'title', title: '設計' }], readableBy: null },
    ]);
  });

  it('@ユーザー名 は、いる人へのリンクにし、呼んだ人を返す', async () => {
    const { deps } = setup();
    expect(await previewMarkdown(deps, human, '@bob と @nobody へ')).toEqual({
      kind: 'rendered',
      html: '<p><a href="/users/u-bob">@bob</a> と @nobody へ</p>',
      mentions: [{ id: 'u-bob', handle: 'bob', displayName: 'ボブ', disabled: false }],
    });
  });

  it('時間の上限までに変換しきれなければ too_complex', async () => {
    const { deps } = setup();
    expect(await previewMarkdown(deps, agent, 'TOO_COMPLEX')).toEqual({ kind: 'too_complex' });
  });
});

describe('publishNote', () => {
  const sessionStartedAt = new Date('2026-11-26T09:00:00+09:00');
  const lastEditedAt = new Date('2026-11-26T09:55:00+09:00');
  const session = { editorId: human.userId, startedAt: sessionStartedAt, lastEditedAt };

  /**
   * ロックした行が row で、下書き（変換に使う）のバージョン番号も同じノート n-1 を用意する。
   * seen は、その下書きを見ていた人が公開に添える公開先（公開範囲と公開中の版の番号）
   */
  const withLocked = (row: NoteForUpdate | null) => {
    const s = setup();
    if (row !== null) {
      s.lockedRows.set('n-1', row);
      s.drafts.set(
        'n-1',
        draft({ version: row.version, body: row.body, visibility: row.visibility }),
      );
    }
    const seen = {
      visibility: row?.visibility ?? 'public',
      publishedRevision: row?.publishedRevision?.number ?? null,
      readers: (row?.readers ?? []).map(({ handle }) => handle),
    };
    return { ...s, seen };
  };

  const published = (decision: NotePublishDecision) => {
    if (decision.kind !== 'publish') throw new Error(`公開していない: ${decision.kind}`);
    return decision.publication;
  };

  it('公開先モデルの各遷移で、公開の結果と保存する版・公開範囲が合う', async () => {
    const outcomes = new Set<string>();
    await conform(
      collectCases(publishTargetSpec()),
      async ({ note, published: publishedBodyNumber }, { publish, state }) => {
        if (!publish) return;
        const { view, audience, result } = publish;
        const body = String(note.body);
        const previous =
          publishedBodyNumber === null
            ? null
            : {
                id: 'old',
                number: publishedBodyNumber,
                body: String(publishedBodyNumber),
                authorType: 'human' as const,
                title: '前のタイトル',
                tags: [],
                emoji: null,
                aiGenerated: false,
                agentRevision: null,
              };
        const row = locked({
          ...note,
          body,
          session: note.body === (publishedBodyNumber ?? 0) ? null : session,
          latestRevision: previous,
          publishedRevision: previous,
        });
        const { deps, onlyPublication, drafts } = withLocked(row);
        drafts.set('n-1', draft({ ...note, body, publishedRevision: publishedBodyNumber }));
        const actual = await publishNote(deps, human, 'n-1', view.baseVersion, {
          visibility: view.target.visibility,
          publishedRevision: view.target.published,
          readers: [],
          audience: view.target.published === null ? { visibility: audience } : undefined,
        });
        expect(actual.kind).toBe(result);
        const decision = onlyPublication();
        if (result === 'published') {
          const write = published(decision);
          expect(write.revision?.number).toBe((publishedBodyNumber ?? 0) + 1);
          expect(write.access?.visibility ?? row.visibility).toBe(state.note.visibility);
          expect(write.renderedHtml).toBe(`<p>${state.published}</p>`);
        } else {
          expect(decision.kind).toBe(result);
        }
        outcomes.add(result);
      },
    );
    expect(outcomes).toEqual(new Set(['published', 'conflict', 'target_changed']));
  });

  it('編集中のセッションがあれば、いまの下書きで publish の人の版を作って閉じ、その版を公開する', async () => {
    const { deps, seen, onlyPublication } = withLocked(
      locked({
        body: '前の本文\n@bob #c',
        session,
      }),
    );
    const result = await publishNote(deps, human, 'n-1', 3, seen);
    const p = published(onlyPublication());
    expect(p).toEqual({
      revision: {
        id: expect.any(String),
        number: 3,
        authorId: session.editorId,
        authorType: 'human',
        tokenId: null,
        startedAt: sessionStartedAt,
        endedAt: lastEditedAt,
        // 最新の版と比べて「@bob#c」の 6 文字が増えた
        charsAdded: 6,
        charsRemoved: 0,
        trigger: 'publish',
        agentRevision: null,
      },
      // 公開する版の HTML は、いまの下書きの本文を変換して作る
      renderedHtml: '<p>前の本文\n<a href="/users/u-bob">@bob</a> #c</p>',
      // 抜粋は変換で本文から作ったもの
      excerpt: '前の本文',
      links: [],
      // 本文で呼んだ人は、呼んだ所の一文と一緒に保存する
      mentions: [{ userId: 'u-bob', sentence: '@bob #c' }],
      headings: [],
      feedWorthy: false,
      // 公開ノートなので、ほかの人に見せる。まだ見せた版がないので、空の本文と比べる
      share: { added: 10, removed: 0 },
      access: null,
      clearOutdated: false,
      at,
      lastFeedAt: null,
      events: [
        { type: 'note.revision_created', noteId: 'n-1', revisionId: p.revision?.id },
        {
          type: 'note.published',
          noteId: 'n-1',
          revisionId: p.revision?.id,
          feed: null,
          authorType: 'human',
          firstPost: false,
          shared: true,
          at: at.toISOString(),
        },
        { type: 'note.first_shared', noteId: 'n-1' },
      ],
    });
    expect(result).toEqual({
      kind: 'published',
      draft: expect.objectContaining({ id: 'n-1' }),
      secrets: clean,
    });
  });

  it('公開ノートなら、公開する版をほかの人に見せた版にし、文字数は 1 つ前に見せた版と比べる（公開中の版や最新の版とは比べない）', async () => {
    const { deps, seen, onlyPublication } = withLocked(
      locked({
        body: '見せた行\n足した行',
        session,
        latestRevision: {
          id: 'r-3',
          number: 3,
          body: '作業途中の行',
          authorType: 'human',
          agentRevision: null,
        },
        publishedRevision: {
          number: 2,
          title: '',
          tags: [],
          emoji: null,
          aiGenerated: false,
          body: '見せた行\n消した行',
        },
        sharedRevision: { number: 2, body: '見せた行\n消した行' },
      }),
    );
    await publishNote(deps, human, 'n-1', 3, seen);
    const { share, events } = published(onlyPublication());
    expect(share).toEqual({ added: 4, removed: 4 });
    // もう見せたことのあるノートは、初めて見せたことにしない
    expect(events.map((e) => e.type)).not.toContain('note.first_shared');
  });

  it('非公開ノートで公開した版は、ほかの人に見せた版にしない（人も AI も）', async () => {
    for (const viewer of [human, agent]) {
      const { deps, seen, onlyPublication } = withLocked(
        locked({
          visibility: 'private',
          session,
        }),
      );
      await publishNote(deps, viewer, 'n-1', 3, seen);
      const { share, events } = published(onlyPublication());
      expect(share).toBeNull();
      expect(events.map((e) => e.type)).not.toContain('note.first_shared');
    }
  });

  it('公開と一緒に見せる相手を変えると、変えたあとの公開範囲で公開し、公開範囲の変更のイベントも記録する', async () => {
    const toPrivate = withLocked(locked({ session, coEditors: [person('dave')] }));
    await publishNote(toPrivate.deps, human, 'n-1', 3, {
      ...toPrivate.seen,
      coEditors: ['dave'],
      audience: { visibility: 'private' },
    });
    const hidden = published(toPrivate.onlyPublication());
    expect(hidden).toMatchObject({
      access: { visibility: 'private', readerIds: [], coEditorIds: [] },
      share: null,
    });
    expect(hidden.events).toContainEqual({ type: 'note.visibility_changed', noteId: 'n-1' });
    expect(hidden.events).not.toContainEqual({ type: 'note.first_shared', noteId: 'n-1' });

    const toPublic = withLocked(
      locked({ session, visibility: 'restricted', readers: [person('carol')] }),
    );
    await publishNote(toPublic.deps, human, 'n-1', 3, {
      ...toPublic.seen,
      audience: { visibility: 'public' },
    });
    expect(published(toPublic.onlyPublication())).toMatchObject({
      access: { visibility: 'public', readerIds: [] },
      share: { added: expect.any(Number) },
    });
  });

  it('公開と一緒に、読める人を一覧ごと替える。いまと同じ相手を送れば、公開だけをする', async () => {
    const row = () => locked({ session, visibility: 'restricted', readers: [person('carol')] });
    for (const [readers, access] of [
      [['carol', 'bob'], { visibility: 'restricted', readerIds: ['u-carol', 'u-bob'] }],
      [['carol'], null],
    ] as const) {
      const { deps, seen, onlyPublication } = withLocked(row());
      await publishNote(deps, human, 'n-1', 3, {
        ...seen,
        audience: { visibility: 'restricted', readers: [...readers] },
      });
      const p = published(onlyPublication());
      if (access === null) expect(p.access).toBeNull();
      else expect(p.access).toMatchObject(access);
    }
  });

  it('確かめた関係が、いまの下書きの関係と違えば公開しない。渡さなければ照合しない', async () => {
    const relation = (id: string): NoteRelation => ({
      id,
      kind: 'supplements',
      condition: null,
      source: { heading: null, evidence: '根拠' },
      target: { noteId: 'n-2', revision: 1, heading: null, evidence: '根拠' },
    });
    for (const [relationIds, kind] of [
      [['r-1', 'r-2'], 'published'],
      [undefined, 'published'],
      [[], 'target_changed'],
      [['r-1'], 'target_changed'],
      [['r-2', 'r-1'], 'target_changed'],
      [['r-1', 'r-2', 'r-3'], 'target_changed'],
    ] as const) {
      const row = locked({ session, relations: [relation('r-1'), relation('r-2')] });
      const { deps, seen, onlyPublication } = withLocked(row);
      const result = await publishNote(deps, human, 'n-1', 3, { ...seen, relationIds });
      expect(result.kind).toBe(kind);
      expect(onlyPublication().kind).toBe(kind === 'published' ? 'publish' : kind);
    }
  });

  it('公開を止めるときは、一緒に送った相手も変えない（確かめた共同編集者の食い違い・いない人・秘密情報）', async () => {
    const audience = { visibility: 'private' as const };
    const cases = [
      { over: {}, options: { audience, coEditors: [] }, kind: 'target_changed' },
      {
        over: {},
        options: { audience: { visibility: 'restricted' as const, readers: ['nobody'] } },
        kind: 'user_not_found',
      },
      { over: { body: 'SECRET' }, options: { audience }, kind: 'secrets_found' },
    ];
    for (const { over, options, kind } of cases) {
      const { deps, seen, onlyPublication } = withLocked(
        locked({ session, coEditors: [person('dave')], ...over }),
      );
      const result = await publishNote(deps, human, 'n-1', 3, { ...seen, ...options });
      expect(result.kind).toBe(kind);
      expect(onlyPublication().kind).not.toBe('publish');
    }
  });

  it('公開と一緒に公開ノートにするなら、前にほかの人に見せた版と比べてフィードに流し、間隔は問わない', async () => {
    const long = 'あ'.repeat(100);
    const version = { title: '題', tags: [], emoji: null, aiGenerated: false };
    const row = {
      visibility: 'private' as const,
      publishedRevision: { ...version, number: 2, body: long },
      lastFeedAt: at,
    };
    const added = `${long}\n${long}`;
    const cases = [
      { over: { body: added }, feed: 'new' },
      { over: { body: added, sharedRevision: { number: 1, body: long } }, feed: 'update' },
      { over: { body: added, sharedRevision: { number: 1, body: added } }, feed: null },
    ];
    for (const { over, feed } of cases) {
      const { deps, seen, onlyPublication } = withLocked(locked({ ...row, ...over }));
      const audience = { visibility: 'public' as const };
      await publishNote(deps, human, 'n-1', 3, { ...seen, audience });
      expect(
        published(onlyPublication()).events.find((e) => e.type === 'note.published'),
      ).toMatchObject({ feed, shared: true });
    }
  });

  it('共同編集者は、公開と一緒に相手を変えられない。相手を変えなければ公開できる', async () => {
    const shared = () => withLocked(locked({ coEditors: [person('dave')] }));
    const dave: Viewer = { ...human, userId: 'u-dave' };
    const refused = shared();
    const audience = { visibility: 'private' as const };
    expect(await publishNote(refused.deps, dave, 'n-1', 3, { ...refused.seen, audience })).toEqual({
      kind: 'forbidden',
    });
    const allowed = shared();
    expect((await publishNote(allowed.deps, dave, 'n-1', 3, allowed.seen)).kind).toBe('published');
  });

  it('変換と秘密情報の検査は、持ち主ではなく、公開した人が頼んだものとして順番を待つ', async () => {
    const { deps, seen } = withLocked(locked({ coEditors: [person('dave')] }));
    const render = vi.spyOn(deps.markdown, 'render');
    const scan = vi.spyOn(deps.secrets, 'scan');
    await publishNote(deps, { ...human, userId: 'u-dave' }, 'n-1', 3, seen);
    expect(render.mock.calls.map(([, resolve]) => resolve.requestedBy)).toEqual(['u-dave']);
    expect(new Set(scan.mock.calls.map(([, by]) => by))).toEqual(new Set(['u-dave']));
  });

  it('「この情報は古い」の印は、持ち主が clearOutdated を付けて公開したときだけ外す。共同編集者は外せない', async () => {
    const shared = () => withLocked(locked({ coEditors: [person('dave')] }));
    const dave: Viewer = { ...human, userId: 'u-dave' };
    for (const viewer of [human, dave]) {
      const kept = shared();
      await publishNote(kept.deps, viewer, 'n-1', 3, kept.seen);
      expect(published(kept.onlyPublication()).clearOutdated).toBe(false);
    }
    const cleared = shared();
    await publishNote(cleared.deps, human, 'n-1', 3, { ...cleared.seen, clearOutdated: true });
    expect(published(cleared.onlyPublication()).clearOutdated).toBe(true);
    const refused = shared();
    expect(
      await publishNote(refused.deps, dave, 'n-1', 3, { ...refused.seen, clearOutdated: true }),
    ).toEqual({ kind: 'forbidden' });
  });

  it('ほかの人にノートを見せたことのない人が、初めて公開してフィードに流すノートだけを、はじめての投稿にする', async () => {
    const long = 'あ'.repeat(100);
    const before = {
      number: 1,
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      body: '前の本文',
    };
    const cases = [
      { row: locked({ body: long }), sharedBefore: false, firstPost: true },
      { row: locked({ body: long }), sharedBefore: true, firstPost: false },
      // 非公開ノートはほかの人に見えない
      { row: locked({ body: long, visibility: 'private' }), sharedBefore: false, firstPost: false },
      // 短くてフィードに流れない
      { row: locked({ body: '短い' }), sharedBefore: false, firstPost: false },
      // 公開し直し
      {
        row: locked({ body: long, publishedRevision: before }),
        sharedBefore: true,
        firstPost: false,
      },
    ];
    for (const { row, sharedBefore, firstPost } of cases) {
      const { deps, seen, onlyPublication, sharers } = withLocked(row);
      if (sharedBefore) sharers.add('u-owner');
      await publishNote(deps, human, 'n-1', 3, seen);
      expect(
        published(onlyPublication()).events.find((e) => e.type === 'note.published'),
      ).toMatchObject({ firstPost, shared: row.visibility === 'public' });
    }
  });

  it('本文の見出しを、原文での位置とともに公開する版と一緒に渡す', async () => {
    const { deps, seen, onlyPublication } = withLocked(locked({ body: '前置き\n## 手順\n本文' }));
    await publishNote(deps, human, 'n-1', 3, seen);
    expect(published(onlyPublication()).headings).toEqual([
      { depth: 2, text: '手順', anchor: '手順', offset: 4 },
    ]);
  });

  it('本文の内部リンクは、持ち主に読めるノートの ID で解決してから HTML にする。AI の公開でも持ち主として解決する', async () => {
    for (const viewer of [human, agent]) {
      const { deps, seen, onlyPublication, resolveQueries, resolvable } = withLocked(
        locked({ body: '[[設計]] と [[未作成]]' }),
      );
      resolvable.set('設計', 'n-2');
      await publishNote(deps, viewer, 'n-1', 3, seen);
      expect(resolveQueries).toEqual([
        {
          refs: [
            { kind: 'title', title: '設計' },
            { kind: 'title', title: '未作成' },
          ],
          readableBy: 'u-owner',
          writers: [],
        },
      ]);
      expect(published(onlyPublication()).renderedHtml).toBe(
        '<p><a href="/notes/n-2">設計</a> と [[未作成]]</p>',
      );
    }
  });

  it('本文の内部リンクのうちリンク先が決まったもののノート ID を、重複なく、変換で取り出したまわりを添えて、バックリンクのために公開する版と一緒に渡す', async () => {
    const { deps, seen, onlyPublication, resolvable, linkable } = withLocked(
      locked({
        body: '[[設計]] と [[未作成]] と [設計](/notes/n-2) と [同僚の設計](/notes/n-3) と [読めない](/notes/n-9)',
      }),
    );
    resolvable.set('設計', 'n-2');
    linkable.add('n-2').add('n-3');
    await publishNote(deps, human, 'n-1', 3, seen);
    expect(published(onlyPublication()).links).toEqual([
      { targetId: 'n-2', context: { heading: null, sentence: 'n-2 への文' } },
      { targetId: 'n-3', context: { heading: null, sentence: 'n-3 への文' } },
    ]);
  });

  it('セッションがなく、最新の版がまだ公開されていなければ、最新の版をそのまま公開する', async () => {
    // AI の書き込みや区切りのジョブで版ができたが、まだ公開していない
    const { deps, seen, onlyPublication } = withLocked(
      locked({
        publishedRevision: {
          number: 1,
          title: '前のタイトル',
          tags: [],
          emoji: null,
          aiGenerated: false,
          body: '前に公開した本文',
        },
        sharedRevision: { number: 1, body: '前に公開した本文' },
      }),
    );
    await publishNote(deps, agent, 'n-1', 3, seen);
    expect(published(onlyPublication())).toMatchObject({
      revision: null,
      events: [{ type: 'note.published', noteId: 'n-1', revisionId: 'r-2' }],
    });
  });

  it('公開のイベントには、公開した版を書いたのが人か AI かを載せる。押したのが人か AI かではない', async () => {
    const agentRevision = {
      id: 'r-2',
      number: 2,
      body: 'AI の本文',
      authorType: 'agent' as const,
      agentRevision: 2,
    };
    const cases = [
      // AI が書いた最新の版を、人が公開する
      {
        row: locked({ body: 'AI の本文', latestRevision: agentRevision }),
        viewer: human,
        authorType: 'agent',
      },
      // 人の編集セッションを、AI が公開する（セッションは人の版になる）
      {
        row: locked({
          session,
          latestRevision: agentRevision,
        }),
        viewer: agent,
        authorType: 'human',
      },
    ];
    for (const { row, viewer, authorType } of cases) {
      const { deps, seen, onlyPublication } = withLocked(row);
      await publishNote(deps, viewer, 'n-1', 3, seen);
      const event = published(onlyPublication()).events.find((e) => e.type === 'note.published');
      expect(event).toMatchObject({
        authorType,
        at: at.toISOString(),
      });
    }
  });

  it('下書きの題・タグ・本文が公開中の版と同じか、まだ何も書いていなければ、何も書かずに unchanged を返す', async () => {
    const same = {
      title: '前のタイトル',
      tags: [],
      emoji: null,
      aiGenerated: false,
      body: '前の本文',
    };
    const cases = [
      locked({ publishedRevision: { number: 2, ...same } }),
      // 打って消しただけでセッションが開いている
      locked({
        session,
        publishedRevision: { number: 2, ...same },
      }),
      // 公開のあとに版ができたが、中身は公開中の版と同じ
      locked({
        latestRevision: {
          id: 'r-3',
          number: 3,
          body: '前の本文',
          authorType: 'human',
          agentRevision: null,
        },
        publishedRevision: { number: 2, ...same },
      }),
      locked({ title: '', body: '', latestRevision: null }),
    ];
    for (const row of cases) {
      const { deps, seen, drafts, onlyPublication } = withLocked(row);
      expect(await publishNote(deps, human, 'n-1', 3, seen)).toEqual({
        kind: 'unchanged',
        draft: drafts.get('n-1'),
        secrets: clean,
      });
      expect(onlyPublication().kind).toBe('unchanged');
    }
  });

  it('題と本文が公開中の版と同じでも、タグが違えば公開する', async () => {
    const { deps, seen, onlyPublication } = withLocked(
      locked({
        tags: ['新しいタグ', '設計'],
        session,
        publishedRevision: {
          number: 2,
          title: '前のタイトル',
          tags: ['設計'],
          emoji: null,
          aiGenerated: false,
          body: '前の本文',
        },
      }),
    );
    expect((await publishNote(deps, human, 'n-1', 3, seen)).kind).toBe('published');
    expect(onlyPublication().kind).toBe('publish');
  });

  it('題・タグ・本文が公開中の版と同じでも、絵文字が違えば公開する', async () => {
    for (const [emoji, published] of [
      ['📘', null],
      [null, '📘'],
      ['🧪', '📘'],
    ] as const) {
      const { deps, seen, onlyPublication } = withLocked(
        locked({
          emoji,
          session,
          publishedRevision: {
            number: 2,
            title: '前のタイトル',
            tags: [],
            emoji: published,
            aiGenerated: false,
            body: '前の本文',
          },
        }),
      );
      expect((await publishNote(deps, human, 'n-1', 3, seen)).kind).toBe('published');
      expect(onlyPublication().kind).toBe('publish');
    }
  });

  it('題・タグ・絵文字・本文が公開中の版と同じでも、AI 生成の印が違えば公開する。本文は変わらないのでフィードには流さない', async () => {
    for (const aiGenerated of [true, false]) {
      const { deps, seen, onlyPublication } = withLocked(
        locked({
          aiGenerated,
          session,
          publishedRevision: {
            number: 2,
            title: '前のタイトル',
            tags: [],
            emoji: null,
            aiGenerated: !aiGenerated,
            body: '前の本文',
          },
        }),
      );
      expect((await publishNote(deps, human, 'n-1', 3, seen)).kind).toBe('published');
      expect(published(onlyPublication()).feedWorthy).toBe(false);
    }
  });

  it('本文などが公開中の版と同じでも、付けた関係が 1 か所でも違えば公開する。同じなら何も書かない', async () => {
    const { source, target } = relation;
    for (const [relations, before, kind] of [
      [[relation], [], 'published'],
      [[], [relation], 'published'],
      [[relation], [{ ...relation, source: { ...source }, target: { ...target } }], 'unchanged'],
      ...(
        [
          { id: 'rel-2' },
          { kind: 'resolves' },
          { condition: 'ほかの条件' },
          { source: { ...source, heading: null } },
          { source: { ...source, evidence: 'ほかの文' } },
          { target: { ...target, noteId: 'n-3' } },
          { target: { ...target, revision: 2 } },
          { target: { ...target, heading: null } },
          { target: { ...target, evidence: 'ほかの文' } },
        ] satisfies Partial<NoteRelation>[]
      ).map((over) => [[relation], [{ ...relation, ...over }], 'published'] as const),
    ] as const) {
      const { deps, seen } = withLocked(
        locked({
          relations: [...relations],
          publishedRevision: {
            number: 2,
            title: '前のタイトル',
            tags: [],
            emoji: null,
            aiGenerated: false,
            body: '前の本文',
            relations: [...before],
          },
        }),
      );
      expect((await publishNote(deps, human, 'n-1', 3, seen)).kind).toBe(kind);
    }
  });

  it('初めての公開は 100 文字以上なら新規としてフィードに流し、流した時刻を記録する', async () => {
    const cases = [
      { body: 'あ'.repeat(99), feed: null, lastFeedAt: null },
      { body: 'あ'.repeat(100), feed: 'new', lastFeedAt: at },
    ];
    for (const { body, feed, lastFeedAt } of cases) {
      const { deps, seen, onlyPublication } = withLocked(
        locked({
          body,
          session,
        }),
      );
      await publishNote(deps, human, 'n-1', 3, seen);
      expect(published(onlyPublication())).toMatchObject({
        feedWorthy: feed !== null,
        lastFeedAt,
        events: [{}, { feed }, { type: 'note.first_shared' }],
      });
    }
  });

  it('2 回目からは、前に公開した版と比べた書き足しで決めて書き足しとして流し、24 時間以内に流していれば流さない', async () => {
    const before = 'い'.repeat(100);
    const body = `${before}\n${'う'.repeat(200)}`;
    const recent = new Date(at.getTime() - 60 * 60 * 1000);
    const cases = [
      { lastFeedAt: null, feed: 'update' },
      { lastFeedAt: recent, feed: null },
    ];
    for (const { lastFeedAt, feed } of cases) {
      const { deps, seen, onlyPublication } = withLocked(
        locked({
          body,
          session,
          latestRevision: { id: 'r-2', number: 2, body, authorType: 'human', agentRevision: null },
          publishedRevision: {
            number: 1,
            title: '前のタイトル',
            tags: [],
            emoji: null,
            aiGenerated: false,
            body: before,
          },
          sharedRevision: { number: 1, body: before },
          lastFeedAt,
        }),
      );
      await publishNote(deps, human, 'n-1', 3, seen);
      expect(published(onlyPublication())).toMatchObject({
        feedWorthy: feed !== null,
        lastFeedAt: feed === null ? lastFeedAt : at,
        events: [{}, { feed }],
      });
    }
  });

  it('ノートがないか読めなければ not_found、持ち主でなければ forbidden で、何も書かない', async () => {
    const cases: [NoteForUpdate | null, Viewer, string][] = [
      [null, human, 'not_found'],
      [locked({ visibility: 'private' }), other, 'not_found'],
      [locked({ visibility: 'private' }), admin, 'not_found'],
      // ゴミ箱のノートは、戻すまで本人にも見つからない
      [locked({ deletedAt: at }), human, 'not_found'],
      [locked({ deletedAt: at }), agent, 'not_found'],
      [locked(), other, 'not_found'],
      [lockedPublished(), other, 'forbidden'],
      [lockedPublished(), adminToken, 'forbidden'],
    ];
    for (const [row, viewer, kind] of cases) {
      const { deps, seen, onlyPublication } = withLocked(row);
      expect(await publishNote(deps, viewer, 'n-1', 3, seen)).toEqual({ kind });
      expect(onlyPublication().kind).toBe(kind);
    }
  });

  it('バージョン番号が食い違えば conflict で、最新の下書きを添え、何も書かない', async () => {
    const { deps, seen, drafts, onlyPublication, renders } = withLocked(locked({ version: 4 }));
    expect(await publishNote(deps, human, 'n-1', 3, seen)).toEqual({
      kind: 'conflict',
      current: drafts.get('n-1'),
      secrets: clean,
    });
    expect(onlyPublication().kind).toBe('conflict');
    // 見ていない下書きは変換しない
    expect(renders()).toBe(0);
  });

  describe('下書きに秘密情報があるとき', () => {
    const withSecret = () =>
      withLocked(
        locked({
          body: '前の本文\ntoken: SECRET',
          session,
        }),
      );
    const findings = [secretFinding({ line: 2, excerpt: 'token: SECRET' })];

    it('人の公開は、確かめたと言うまで secrets_found で止め、見つけた箇所を返し、何も書かない', async () => {
      const { deps, seen, onlyPublication } = withSecret();
      expect(await publishNote(deps, human, 'n-1', 3, seen)).toEqual({
        kind: 'secrets_found',
        secrets: { findings, complete: true },
      });
      expect(onlyPublication().kind).toBe('secrets');
    });

    it('人が確かめたと言えば、そのまま公開する', async () => {
      const { deps, seen, onlyPublication } = withSecret();
      const result = await publishNote(deps, human, 'n-1', 3, { ...seen, confirmSecrets: true });
      expect(result.kind).toBe('published');
      expect(onlyPublication().kind).toBe('publish');
    });

    it('AI の公開は、確かめたと言っても secrets_refused で断り、何も書かない', async () => {
      for (const options of [{}, { confirmSecrets: true }]) {
        const { deps, seen, onlyPublication } = withSecret();
        expect(await publishNote(deps, agent, 'n-1', 3, { ...seen, ...options })).toEqual({
          kind: 'secrets_refused',
          secrets: { findings, complete: true },
        });
        expect(onlyPublication().kind).toBe('secrets');
      }
    });

    it('公開中の版と同じなら、秘密情報があっても unchanged を返す', async () => {
      const body = 'token: SECRET';
      const { deps, seen } = withLocked(
        locked({
          body,
          publishedRevision: {
            number: 2,
            title: '前のタイトル',
            tags: [],
            emoji: null,
            aiGenerated: false,
            body,
          },
        }),
      );
      expect((await publishNote(deps, human, 'n-1', 3, seen)).kind).toBe('unchanged');
    });
  });

  describe('公開と一緒に公開ノートにするとき', () => {
    const audience = { visibility: 'public' as const };

    it('下書きを読んだあとに公開ノートでなくなっていれば、以前の版を調べていないので、公開先から確かめ直してもらう', async () => {
      const { deps, seen, drafts, onlyPublication } = withLocked(
        locked({ session, visibility: 'private' }),
      );
      drafts.set('n-1', draft({ version: 3, visibility: 'public' }));
      const result = await publishNote(deps, human, 'n-1', 3, { ...seen, audience });
      expect(result.kind).toBe('target_changed');
      expect(onlyPublication().kind).toBe('target_changed');
    });

    it('以前の版を調べるのは、断るかを決めるときだけ。変えられない共同編集者と、もう確かめた人では読まない', async () => {
      for (const { viewer, confirmSecrets, reads } of [
        { viewer: human, confirmSecrets: false, reads: 1 },
        { viewer: human, confirmSecrets: true, reads: 0 },
        { viewer: agent, confirmSecrets: true, reads: 1 },
        { viewer: { ...human, userId: 'u-dave' }, confirmSecrets: false, reads: 0 },
      ]) {
        const { deps, seen } = withLocked(
          locked({ session, visibility: 'restricted', coEditors: [person('dave')] }),
        );
        let listed = 0;
        deps.notes.listRevisions = async () => {
          listed++;
          return [];
        };
        await publishNote(deps, viewer, 'n-1', 3, { ...seen, audience, confirmSecrets });
        expect(listed).toBe(reads);
      }
    });
  });

  describe('本文が長すぎて秘密情報を調べきれなかったとき', () => {
    const tooLong = () =>
      withLocked(
        locked({
          body: '前の本文\nTOO_LONG',
          session,
        }),
      );
    const unchecked = { findings: [], complete: false };

    it('人の公開は、確かめたと言うまで secrets_found で止める', async () => {
      const { deps, seen, onlyPublication } = tooLong();
      expect(await publishNote(deps, human, 'n-1', 3, seen)).toEqual({
        kind: 'secrets_found',
        secrets: unchecked,
      });
      expect(onlyPublication().kind).toBe('secrets');
    });

    it('人が確かめたと言えば、そのまま公開する', async () => {
      const { deps, seen } = tooLong();
      const result = await publishNote(deps, human, 'n-1', 3, { ...seen, confirmSecrets: true });
      expect(result.kind).toBe('published');
    });

    it('AI の公開は、確かめたと言っても secrets_refused で断る', async () => {
      for (const options of [{}, { confirmSecrets: true }]) {
        const { deps, seen } = tooLong();
        expect(await publishNote(deps, agent, 'n-1', 3, { ...seen, ...options })).toEqual({
          kind: 'secrets_refused',
          secrets: unchecked,
        });
      }
    });
  });

  describe('本文の変換が時間の上限までに終わらなかったとき', () => {
    const tooComplex = (row = locked()) =>
      withLocked({
        ...row,
        body: 'TOO_COMPLEX',
        session,
      });

    it('人も AI も too_complex で、公開しない', async () => {
      for (const viewer of [human, agent]) {
        const { deps, seen, onlyPublication } = tooComplex();
        expect(await publishNote(deps, viewer, 'n-1', 3, seen)).toEqual({ kind: 'too_complex' });
        expect(onlyPublication().kind).toBe('too_complex');
      }
    });

    it('持ち主でなければ、変換できなくても forbidden で、本文のことを明かさない', async () => {
      const { deps, seen } = tooComplex(lockedPublished());
      expect(await publishNote(deps, other, 'n-1', 3, seen)).toEqual({ kind: 'forbidden' });
    });
  });

  describe('押した人が確かめた公開先（公開範囲と、比べた公開中の版）', () => {
    const shown = {
      number: 2,
      title: '前のタイトル',
      tags: [],
      emoji: null,
      aiGenerated: false,
      body: '公開した本文',
    };
    /** 版 2 を公開したあと、下書きに追記したノート */
    const appended = (over: Partial<NoteForUpdate> = {}) =>
      withLocked(
        locked({
          body: '公開した本文\n追記',
          session,
          publishedRevision: shown,
          ...over,
        }),
      );

    it('公開範囲だけがほかの画面で変わっていれば、どちらの向きでも target_changed で、いまの下書きを返し、何も書かない', async () => {
      const cases = [
        { confirmed: 'private', current: 'public' },
        { confirmed: 'public', current: 'private' },
      ] as const;
      for (const { confirmed, current } of cases) {
        const { deps, drafts, onlyPublication } = appended({ visibility: current });
        expect(
          await publishNote(deps, human, 'n-1', 3, {
            visibility: confirmed,
            publishedRevision: 2,
            readers: [],
          }),
        ).toEqual({ kind: 'target_changed', current: drafts.get('n-1'), secrets: clean });
        // 公開のイベントも記録しない
        expect(onlyPublication()).toEqual({ kind: 'target_changed' });
      }
    });

    it('公開範囲が同じでも、比べた公開中の版がほかの画面で変わっていれば target_changed（まだ公開していないと見ていた場合も）', async () => {
      for (const publishedRevision of [1, null]) {
        const { deps, onlyPublication } = appended();
        const result = await publishNote(deps, human, 'n-1', 3, {
          visibility: 'public',
          publishedRevision,
          readers: [],
        });
        expect(result.kind).toBe('target_changed');
        expect(onlyPublication()).toEqual({ kind: 'target_changed' });
      }
    });

    it('公開範囲・公開中の版・バージョン番号がすべて合えば、そのまま 1 回で公開する', async () => {
      for (const visibility of ['public', 'private'] as const) {
        const { deps, onlyPublication } = appended({ visibility });
        const result = await publishNote(deps, human, 'n-1', 3, {
          visibility,
          publishedRevision: 2,
          readers: [],
        });
        expect(result.kind).toBe('published');
        expect(published(onlyPublication()).share === null).toBe(visibility === 'private');
      }
    });

    it('まだ公開していなくても、公開範囲がほかの画面で変わっていれば、どちらの向きでも target_changed で何も書かない', async () => {
      // タブ A で開いたあと、タブ B の読む画面で公開範囲を変えた。A が見ていた古い公開範囲では公開しない
      const cases = [
        { confirmed: 'public', current: 'private' },
        { confirmed: 'private', current: 'public' },
      ] as const;
      for (const { confirmed, current } of cases) {
        const { deps, drafts, onlyPublication } = withLocked(locked({ visibility: current }));
        expect(
          await publishNote(deps, human, 'n-1', 3, {
            visibility: confirmed,
            publishedRevision: null,
            readers: [],
          }),
        ).toEqual({ kind: 'target_changed', current: drafts.get('n-1'), secrets: clean });
        expect(onlyPublication()).toEqual({ kind: 'target_changed' });
      }
    });

    it('初めての公開も、いまの公開範囲で公開する。非公開なら見せた版にせず、公開なら見せた版にする', async () => {
      const privately = withLocked(locked({ visibility: 'private' }));
      const hidden = await publishNote(privately.deps, human, 'n-1', 3, {
        visibility: 'private',
        publishedRevision: null,
        readers: [],
      });
      expect(hidden.kind).toBe('published');
      expect(published(privately.onlyPublication()).share).toBeNull();

      const openly = withLocked(locked({ visibility: 'public' }));
      await publishNote(openly.deps, human, 'n-1', 3, {
        visibility: 'public',
        publishedRevision: null,
        readers: [],
      });
      expect(published(openly.onlyPublication()).share).toEqual({ added: 4, removed: 0 });
    });

    it('AI の公開でも同じく照合する（公開したあとも、まだ公開していなくても）', async () => {
      const changed = appended({ visibility: 'public' });
      const refused = await publishNote(changed.deps, agent, 'n-1', 3, {
        visibility: 'private',
        publishedRevision: 2,
        readers: [],
      });
      expect(refused.kind).toBe('target_changed');

      const first = withLocked(locked({ visibility: 'private' }));
      const stopped = await publishNote(first.deps, agent, 'n-1', 3, {
        visibility: 'public',
        publishedRevision: null,
        readers: [],
      });
      expect(stopped.kind).toBe('target_changed');
      expect(first.onlyPublication()).toEqual({ kind: 'target_changed' });
    });

    it('指定した人が、確かめたときから増えても減っても入れ替わっても target_changed。同じ人なら順番によらず公開し、ほかの人に見せた版にはしない', async () => {
      const row = { visibility: 'restricted', readers: [person('bob'), person('carol')] } as const;
      const over = { ...row, readers: [...row.readers] };
      for (const readers of [[], ['bob'], ['bob', 'dave'], ['bob', 'carol', 'dave']]) {
        const { deps, onlyPublication } = appended(over);
        const result = await publishNote(deps, human, 'n-1', 3, {
          visibility: 'restricted',
          publishedRevision: 2,
          readers,
        });
        expect(result.kind).toBe('target_changed');
        expect(onlyPublication()).toEqual({ kind: 'target_changed' });
      }
      const { deps, onlyPublication } = appended(over);
      const result = await publishNote(deps, human, 'n-1', 3, {
        visibility: 'restricted',
        publishedRevision: 2,
        readers: ['carol', 'bob'],
      });
      expect(result.kind).toBe('published');
      expect(published(onlyPublication()).share).toBeNull();
    });

    it('読者と共同編集者を別々に照合し、どちらも確認した人と同じときだけ公開する', async () => {
      const groups = [[], ['bob'], ['carol'], ['carol', 'bob']];
      for (const readers of groups) {
        for (const coEditors of groups) {
          const { deps, onlyPublication } = appended({
            visibility: 'restricted',
            readers: [person('bob'), person('carol')],
            coEditors: [person('carol')],
          });
          const result = await publishNote(deps, human, 'n-1', 3, {
            visibility: 'restricted',
            publishedRevision: 2,
            readers,
            coEditors,
          });
          const matches =
            readers.length === 2 && coEditors.length === 1 && coEditors[0] === 'carol';
          expect(result.kind, JSON.stringify({ readers, coEditors })).toBe(
            matches ? 'published' : 'target_changed',
          );
          if (matches) expect(published(onlyPublication()).access).toBeNull();
          else expect(onlyPublication()).toEqual({ kind: 'target_changed' });
        }
      }
    });

    it('バージョン番号の食い違いは、公開先の食い違いより先に conflict にする', async () => {
      const { deps } = appended({ version: 4, visibility: 'private' });
      const result = await publishNote(deps, human, 'n-1', 3, {
        visibility: 'public',
        publishedRevision: 2,
        readers: [],
      });
      expect(result.kind).toBe('conflict');
    });

    it('秘密情報を確かめた印を付けていても、公開先が変わっていれば target_changed で公開しない。合っていれば公開する', async () => {
      const body = '公開した本文\ntoken: SECRET';
      const changed = appended({ body, visibility: 'public' });
      const stopped = await publishNote(changed.deps, human, 'n-1', 3, {
        confirmSecrets: true,
        visibility: 'private',
        publishedRevision: 2,
        readers: [],
      });
      expect(stopped.kind).toBe('target_changed');
      expect(changed.onlyPublication()).toEqual({ kind: 'target_changed' });

      const same = appended({ body, visibility: 'private' });
      const confirmed = await publishNote(same.deps, human, 'n-1', 3, {
        confirmSecrets: true,
        visibility: 'private',
        publishedRevision: 2,
        readers: [],
      });
      expect(confirmed.kind).toBe('published');
    });
  });

  describe('返す下書きに付ける、秘密情報の検査の結果', () => {
    const { title } = draft();
    it('公開の判定で調べた本文をそのまま返すなら、その結果を付け、調べ直さない', async () => {
      const body = '前の本文\n追記';
      const shown = {
        number: 2,
        title: '前のタイトル',
        tags: [],
        emoji: null,
        aiGenerated: false,
        body,
      };
      const cases = [
        { row: locked({ body, session }), over: {}, kind: 'published' },
        { row: locked({ body, publishedRevision: shown }), over: {}, kind: 'unchanged' },
        // 公開範囲だけがほかの画面で変わった。返すいまの下書きの本文は同じ
        {
          row: locked({ body, session }),
          over: { visibility: 'private' as const },
          kind: 'target_changed',
        },
      ];
      for (const { row, over, kind } of cases) {
        const { deps, seen, scans } = withLocked(row);
        expect(await publishNote(deps, human, 'n-1', 3, { ...seen, ...over })).toMatchObject({
          kind,
          secrets: clean,
        });
        expect(scans).toEqual([title, body]);
      }
    });

    it('確かめたうえで公開した本文は、見つけた箇所も調べきれなかったことも、調べ直さずに付ける', async () => {
      const cases = [
        {
          body: '前の本文\ntoken: SECRET',
          secrets: {
            findings: [secretFinding({ line: 2, excerpt: 'token: SECRET' })],
            complete: true,
          },
        },
        { body: '前の本文\nTOO_LONG', secrets: { findings: [], complete: false } },
      ];
      for (const { body, secrets } of cases) {
        const { deps, seen, scans } = withLocked(locked({ body, session }));
        const result = await publishNote(deps, human, 'n-1', 3, { ...seen, confirmSecrets: true });
        expect(result).toMatchObject({ kind: 'published', secrets });
        expect(scans).toEqual([title, body]);
      }
    });

    it('見ていた下書きが古ければ、返すいまの下書きだけを調べて付ける', async () => {
      const body = 'ほかの画面の追記 SECRET';
      const { deps, seen, scans } = withLocked(locked({ version: 4, body, session }));
      expect(await publishNote(deps, human, 'n-1', 3, seen)).toMatchObject({
        kind: 'conflict',
        secrets: { findings: [secretFinding({ excerpt: body })], complete: true },
      });
      expect(scans).toEqual([title, body]);
    });

    it('調べたあとに下書きが書き換わっていれば、調べた結果を使わず、返すいまの下書きを調べ直して付ける', async () => {
      const latest = 'ほかの画面の追記 SECRET';
      const { deps, seen, drafts, scans } = withLocked(locked({ version: 4, body: latest }));
      // 判定のために読むときは、まだ書き換わる前
      deps.notes.findDraft = async () => draft({ version: 3, body: '見ていた本文' });
      expect(await publishNote(deps, human, 'n-1', 3, seen)).toEqual({
        kind: 'conflict',
        current: drafts.get('n-1'),
        secrets: { findings: [secretFinding({ excerpt: latest })], complete: true },
      });
      expect(scans).toEqual([title, '見ていた本文', title, latest]);
    });

    it('検査に失敗したら、確かめたと言っても公開しない', async () => {
      const { deps, seen, publications } = withLocked(locked({ session }));
      deps.secrets.scan = async () => {
        throw new Error('検査のスレッドが落ちた');
      };
      await expect(
        publishNote(deps, human, 'n-1', 3, { ...seen, confirmSecrets: true }),
      ).rejects.toThrow();
      expect(publications).toEqual([]);
    });
  });

  it('変換のあとロックするまでに下書きが書き換わっても、ロックした行のバージョン番号で conflict にする', async () => {
    const { deps, seen, drafts, onlyPublication } = withLocked(locked({ version: 4 }));
    // 変換に使う下書きは、まだ 3 のときに読んだ
    drafts.set('n-1', draft({ version: 3 }));
    expect((await publishNote(deps, human, 'n-1', 3, seen)).kind).toBe('conflict');
    expect(onlyPublication().kind).toBe('conflict');
  });
});

describe('closeIdleSessions', () => {
  /** at（10:00）の時点で、止まってから 10 分経ったセッション */
  const idle = {
    editorId: 'u-editor',
    startedAt: new Date('2026-11-26T09:30:00+09:00'),
    lastEditedAt: new Date('2026-11-26T09:50:00+09:00'),
  };
  /** 止まってから 1 分だが、始まってから 60 分経ったセッション */
  const tooLong = {
    editorId: 'u-editor',
    startedAt: new Date('2026-11-26T09:00:00+09:00'),
    lastEditedAt: new Date('2026-11-26T09:59:00+09:00'),
  };
  /** 止まってから 9 分、始まってから 30 分。まだ区切らない */
  const fresh = {
    editorId: 'u-editor',
    startedAt: new Date('2026-11-26T09:30:00+09:00'),
    lastEditedAt: new Date('2026-11-26T09:51:00+09:00'),
  };

  /** ロックして読む行と、開いているセッションの一覧を、同じ内容で用意する */
  const withRows = (rows: Record<string, NoteForUpdate>) => {
    const s = setup();
    for (const [noteId, row] of Object.entries(rows)) {
      s.lockedRows.set(noteId, row);
      if (row.session !== null) s.listed.push({ noteId, session: row.session });
    }
    return s;
  };

  it('止まってから 10 分か、始まってから 60 分経ったセッションを版にして閉じ、閉じた数を返す', async () => {
    const { deps, closed } = withRows({
      'n-idle': locked({ session: idle }),
      'n-long': locked({ session: tooLong }),
      'n-fresh': locked({ session: fresh }),
      'n-none': locked(),
    });
    expect(await closeIdleSessions(deps)).toBe(2);
    expect([...closed.keys()].toSorted()).toEqual(['n-idle', 'n-long']);
    expect(closed.get('n-idle')?.revision?.trigger).toBe('idle');
    expect(closed.get('n-long')?.revision?.trigger).toBe('max_duration');
  });

  it('区切るセッションがなければ、何も書かずに 0 を返す', async () => {
    const cases: Record<string, NoteForUpdate>[] = [{}, { 'n-fresh': locked({ session: fresh }) }];
    for (const rows of cases) {
      const { deps, closed } = withRows(rows);
      expect(await closeIdleSessions(deps)).toBe(0);
      expect(closed.size).toBe(0);
    }
  });

  it('いまの下書きで、編集していた人の版を、セッションの開始から最終編集までとして最新の版の次の番号で作る。公開はしない', async () => {
    const { deps, closed } = withRows({
      'n-1': locked({
        ownerId: 'u-writer',
        body: '前の本文\n追記',
        session: idle,
        latestRevision: {
          id: 'r-2',
          number: 2,
          body: '前の本文',
          authorType: 'human',
          agentRevision: null,
        },
      }),
    });
    await closeIdleSessions(deps);
    const closing = closed.get('n-1');
    expect(closing).toEqual({
      revision: {
        id: expect.any(String),
        number: 3,
        authorId: idle.editorId,
        authorType: 'human',
        tokenId: null,
        startedAt: idle.startedAt,
        endedAt: idle.lastEditedAt,
        // 最新の版と比べて「追記」の 2 文字が増えた
        charsAdded: 2,
        charsRemoved: 0,
        trigger: 'idle',
        agentRevision: null,
      },
      next: null,
      at,
      events: [{ type: 'note.revision_created', noteId: 'n-1', revisionId: closing?.revision?.id }],
    });
  });

  it('まだ版がないノートでは版 1 になる', async () => {
    const { deps, closed } = withRows({
      'n-1': locked({ body: 'あ'.repeat(100), session: idle, latestRevision: null }),
    });
    await closeIdleSessions(deps);
    expect(closed.get('n-1')).toMatchObject({ revision: { number: 1, charsAdded: 100 } });
  });

  it('一覧を読んだあとに、閉じられたか、書き足されたか、なくなったノートは、ロックして読み直して区切らない', async () => {
    const { deps, listed, lockedRows, closed } = setup();
    for (const noteId of ['n-closed', 'n-edited', 'n-gone']) listed.push({ noteId, session: idle });
    // AI の書き込みが先にセッションを閉じた
    lockedRows.set('n-closed', locked());
    // 自動保存が最終編集を 1 分前に進めた
    lockedRows.set(
      'n-edited',
      locked({
        session: { ...idle, lastEditedAt: new Date('2026-11-26T09:59:00+09:00') },
      }),
    );
    expect(await closeIdleSessions(deps)).toBe(0);
    expect(closed.size).toBe(0);
  });
});

describe('公開範囲とゴミ箱', () => {
  /** ロックした行が row のノート n-1 を用意する */
  const withLocked = (row: NoteForUpdate | null) => {
    const s = setup();
    if (row !== null) {
      s.lockedRows.set('n-1', row);
      s.drafts.set(
        'n-1',
        draft({ version: row.version, visibility: row.visibility, deletedAt: row.deletedAt }),
      );
      const { publishedRevision: published } = row;
      if (published) s.revisions.set('n-1', [{ ...published } as unknown as Revision]);
    }
    return s;
  };

  /** 書き換えを許さない場合。ないか読めなければ not_found、読めても持ち主でなければ forbidden */
  const deniedCases: [NoteForUpdate | null, Viewer, 'not_found' | 'forbidden'][] = [
    [null, human, 'not_found'],
    [locked({ visibility: 'private' }), other, 'not_found'],
    // 管理者が画面から他人の非公開ノートを読むのは別の入口に限るので、ここでは見つからない扱い
    [locked({ visibility: 'private' }), admin, 'not_found'],
    // ゴミ箱のノートは、戻すまで本人にも見つからない
    [locked({ deletedAt: at }), human, 'not_found'],
    [locked({ deletedAt: at }), agent, 'not_found'],
    [locked(), other, 'not_found'],
    [lockedPublished(), other, 'forbidden'],
    [lockedPublished(), admin, 'forbidden'],
    [lockedPublished(), adminToken, 'forbidden'],
  ];

  describe('changeVisibility', () => {
    it('公開範囲を変えて公開範囲の変更のイベントを記録し、書いたあとの下書きを返す。ゴミ箱には入れない（人も AI も）', async () => {
      for (const viewer of [human, agent]) {
        const { deps, drafts, onlyAccessChange } = withLocked(locked());
        expect(
          await changeVisibility(
            deps,
            viewer,
            'n-1',
            { visibility: 'private' },
            { publishedRevision: null },
          ),
        ).toEqual({
          kind: 'updated',
          draft: drafts.get('n-1'),
        });
        expect(drafts.get('n-1')).toMatchObject({ visibility: 'private', version: 3 });
        expect(onlyAccessChange()).toEqual({
          kind: 'write',
          change: {
            visibility: 'private',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: null,
            share: null,
            events: [{ type: 'note.visibility_changed', noteId: 'n-1' }],
          },
        });
      }
    });

    it('調べる版が見つからなければ、調べきれなかったことにして止める。公開中の版がないか、非公開にするなら調べない', async () => {
      const row = { ...lockedPublished(), visibility: 'private' as const };
      const missing = withLocked(row);
      // いったん決めてから調べるまでの間に、ノートが完全に消えた
      missing.revisions.clear();
      const widen = { visibility: 'public' as const };
      expect(
        await changeVisibility(missing.deps, agent, 'n-1', widen, { publishedRevision: 2 }),
      ).toEqual({ kind: 'secrets_refused', secrets: { findings: [], complete: false } });
      expect(missing.onlyAccessChange()).toEqual({ kind: 'secrets' });

      for (const [current, next, publishedRevision] of [
        [locked({ visibility: 'private' }), widen, null],
        [lockedPublished(), { visibility: 'private' as const }, 2],
      ] as const) {
        const { deps, scans } = withLocked(current);
        const result = await changeVisibility(deps, agent, 'n-1', next, { publishedRevision });
        expect(result.kind).toBe('updated');
        expect(scans).toEqual([]);
      }
    });

    it('秘密情報を調べて返すのは、変えられる人だけ。読める人が増える変更でも、ほかの人には、調べずに断るわけだけを返す', async () => {
      const readable = {
        ...lockedPublished(),
        visibility: 'restricted' as const,
        readers: [{ id: other.userId, handle: 'other', displayName: 'Other', disabled: false }],
      };
      for (const { readers, kind } of [
        { readers: readable.readers, kind: 'forbidden' },
        { readers: [], kind: 'not_found' },
      ]) {
        const { deps, revisions, scans } = withLocked({ ...readable, readers });
        revisions.set('n-1', [{ number: 2, body: 'SECRET' } as Revision]);
        const expected = { publishedRevision: 2 };
        expect([
          await changeVisibility(deps, other, 'n-1', { visibility: 'public' }, expected),
          await addReader(deps, other, 'n-1', 'bob', expected),
        ]).toEqual([{ kind }, { kind }]);
        expect(scans).toEqual([]);
      }
    });

    it('公開ノートにすると、まだ見せていない公開中の版をほかの人に見せた版にし、文字数は 1 つ前に見せた版と比べる', async () => {
      const { deps, onlyAccessChange } = withLocked(
        locked({
          visibility: 'private',
          publishedRevision: {
            number: 4,
            title: '',
            tags: [],
            emoji: null,
            aiGenerated: false,
            body: '見せた行\n足した行',
          },
          sharedRevision: { number: 2, body: '見せた行\n消した行' },
        }),
      );
      await changeVisibility(
        deps,
        human,
        'n-1',
        { visibility: 'public' },
        { publishedRevision: 4 },
      );
      expect(onlyAccessChange()).toMatchObject({
        kind: 'write',
        change: {
          visibility: 'public',
          share: { added: 4, removed: 4 },
          events: [{ type: 'note.visibility_changed', noteId: 'n-1' }],
        },
      });
    });

    it('一度も公開ノートとして見せていない公開中の版を公開ノートにすると、初めて見せたことをイベントにする', async () => {
      const { deps, onlyAccessChange } = withLocked(
        locked({
          visibility: 'private',
          publishedRevision: {
            number: 1,
            title: '',
            tags: [],
            emoji: null,
            aiGenerated: false,
            body: '非公開で公開した行',
          },
        }),
      );
      await changeVisibility(
        deps,
        human,
        'n-1',
        { visibility: 'public' },
        { publishedRevision: 1 },
      );
      expect(onlyAccessChange()).toMatchObject({
        change: {
          events: [
            { type: 'note.visibility_changed', noteId: 'n-1' },
            { type: 'note.first_shared', noteId: 'n-1' },
          ],
        },
      });
    });

    it('公開ノートにして初めて見せる版を、公開と同じ決まりで、前に見せた版と比べてフィードに流す', async () => {
      const feedOf = async (body: string, over: Parameters<typeof locked>[0] = {}) => {
        const publishedRevision: LockedPublished = {
          id: 'r-4',
          number: 4,
          title: '',
          tags: [],
          emoji: null,
          aiGenerated: false,
          body,
          authorType: 'agent',
        };
        const { deps, onlyAccessChange } = withLocked(
          locked({ visibility: 'private', publishedRevision, ...over }),
        );
        await changeVisibility(
          deps,
          human,
          'n-1',
          { visibility: 'public' },
          { publishedRevision: 4 },
        );
        const decision = onlyAccessChange();
        const [event] = decision.kind === 'write' ? decision.change.events : [];
        return event?.type === 'note.visibility_changed' ? event.feed : undefined;
      };
      const long = 'あ'.repeat(100);
      const item = { revisionId: 'r-4', authorType: 'agent', at: at.toISOString() };
      // 初めて見せるなら、非公開の間に流したばかりでも流す
      expect(await feedOf(long, { lastFeedAt: at })).toEqual({ ...item, kind: 'new' });
      expect(await feedOf('短い')).toBeUndefined();
      const seen = { number: 2, body: long };
      // 前に流したのは、ほかの人に見せていない版かもしれないので、間隔は問わない
      expect(await feedOf(`${long}\n${long}`, { sharedRevision: seen, lastFeedAt: at })).toEqual({
        ...item,
        kind: 'update',
      });
      expect(await feedOf(`${long}\n少し`, { sharedRevision: seen })).toBeUndefined();
    });

    it('公開ノートにしても、公開中の版がもう見せた版か、まだ公開していなければ、見せた版を変えない。非公開にするときも変えない', async () => {
      const published = {
        number: 2,
        title: '',
        tags: [],
        emoji: null,
        aiGenerated: false,
        body: '見せた行',
      };
      const cases: [NoteForUpdate, 'public' | 'private'][] = [
        [
          locked({
            visibility: 'private',
            publishedRevision: published,
            sharedRevision: { number: 2, body: '見せた行' },
          }),
          'public',
        ],
        [locked({ visibility: 'private' }), 'public'],
        [locked({ publishedRevision: published }), 'private'],
      ];
      for (const [row, visibility] of cases) {
        const { deps, onlyAccessChange } = withLocked(row);
        await changeVisibility(
          deps,
          human,
          'n-1',
          { visibility },
          {
            publishedRevision: row.publishedRevision?.number ?? null,
          },
        );
        expect(onlyAccessChange()).toMatchObject({ kind: 'write', change: { share: null } });
      }
    });

    it('いまと同じ公開範囲なら、何も書かずにいまの下書きを返す', async () => {
      const { deps, drafts, onlyAccessChange } = withLocked(locked({ visibility: 'private' }));
      expect(
        await changeVisibility(
          deps,
          human,
          'n-1',
          { visibility: 'private' },
          { publishedRevision: null },
        ),
      ).toEqual({
        kind: 'updated',
        draft: drafts.get('n-1'),
      });
      expect(onlyAccessChange()).toEqual({ kind: 'unchanged' });
    });

    it('比べた公開中の版がほかの画面で変わっていれば、公開範囲を変えずに target_changed で、いまの下書きを返す（同じ公開範囲を送っても）', async () => {
      // タブ A がまだ公開していないと見ているあいだに、タブ B が非公開のまま版 2 を公開した。A の「公開」で版 2 を全員に見せない
      for (const visibility of ['public', 'private'] as const) {
        const { deps, drafts, onlyAccessChange } = withLocked(
          locked({
            visibility: 'private',
            publishedRevision: {
              number: 2,
              title: '',
              tags: [],
              emoji: null,
              aiGenerated: false,
              body: '非公開で公開した行',
            },
          }),
        );
        expect(
          await changeVisibility(deps, human, 'n-1', { visibility }, { publishedRevision: null }),
        ).toEqual({ kind: 'target_changed', current: drafts.get('n-1') });
        expect(onlyAccessChange()).toEqual({ kind: 'target_changed' });
      }
    });

    it('比べた公開中の版がいまと同じなら公開範囲を変える', async () => {
      const published = {
        number: 2,
        title: '',
        tags: [],
        emoji: null,
        aiGenerated: false,
        body: '公開した行',
      };
      const cases: [NoteForUpdate, { publishedRevision: number | null }][] = [
        [locked({ visibility: 'private' }), { publishedRevision: null }],
        [locked({ visibility: 'private', publishedRevision: published }), { publishedRevision: 2 }],
      ];
      for (const [row, expected] of cases) {
        const { deps, onlyAccessChange } = withLocked(row);
        const result = await changeVisibility(
          deps,
          human,
          'n-1',
          { visibility: 'public' },
          expected,
        );
        expect(result.kind).toBe('updated');
        expect(onlyAccessChange()).toMatchObject({
          kind: 'write',
          change: { visibility: 'public' },
        });
      }
    });

    it('ノートがないか読めなければ not_found、持ち主でなければ forbidden で、何も書かない', async () => {
      for (const [row, viewer, kind] of deniedCases) {
        const { deps, onlyAccessChange } = withLocked(row);
        expect(
          await changeVisibility(
            deps,
            viewer,
            'n-1',
            { visibility: 'private' },
            { publishedRevision: null },
          ),
        ).toEqual({ kind });
        expect(onlyAccessChange()).toEqual({ kind });
      }
    });
  });

  describe('changeVisibility で指定した人だけにする', () => {
    it('指定した人だけにした直後はだれも指定せず、ほかの公開範囲に変えると指定した人を残さない', async () => {
      const opened = withLocked(locked());
      await changeVisibility(
        opened.deps,
        human,
        'n-1',
        { visibility: 'restricted' },
        { publishedRevision: null },
      );
      expect(opened.onlyAccessChange()).toMatchObject({
        change: { visibility: 'restricted', readerIds: [], coEditorIds: [], share: null },
      });
      for (const visibility of ['public', 'private'] as const) {
        const s = withLocked(locked({ visibility: 'restricted', readers: [person('bob')] }));
        await changeVisibility(s.deps, human, 'n-1', { visibility }, { publishedRevision: null });
        expect(s.onlyAccessChange()).toMatchObject({ change: { visibility, readerIds: [] } });
      }
    });

    it('もう指定した人だけなら、指定した人を消さずに何も書かない', async () => {
      const { deps, onlyAccessChange } = withLocked(
        locked({ visibility: 'restricted', readers: [person('bob')] }),
      );
      await changeVisibility(
        deps,
        human,
        'n-1',
        { visibility: 'restricted' },
        { publishedRevision: null },
      );
      expect(onlyAccessChange()).toEqual({ kind: 'unchanged' });
    });
  });

  describe('changeVisibility で、公開範囲と読める人をまとめて変える', () => {
    const shared = () =>
      locked({
        visibility: 'restricted',
        readers: [person('carol')],
        coEditors: [person('dave')],
      });
    const seen = { visibility: 'restricted' as const, readers: ['carol'], coEditors: ['dave'] };
    const change = (
      row: NoteForUpdate,
      visibility: 'public' | 'restricted' | 'private',
      readers?: string[],
      confirmed?: Parameters<typeof changeVisibility>[4]['confirmed'],
    ) => {
      const s = withLocked(row);
      return changeVisibility(
        s.deps,
        human,
        'n-1',
        { visibility, readers },
        { publishedRevision: null, confirmed },
      ).then((result) => ({ result, decision: s.onlyAccessChange() }));
    };

    it('読める人の一覧ごと替える。前から指定している人は、無効になっていても残せる。重なりは除く', async () => {
      const { decision } = await change(shared(), 'restricted', ['carol', 'bob', 'bob']);
      expect(decision).toMatchObject({
        kind: 'write',
        change: { visibility: 'restricted', readerIds: ['u-carol', 'u-bob'] },
      });
      // 共同編集者は変えない
      expect(decision).toMatchObject({ change: { coEditorIds: ['u-dave'] } });
    });

    it('いまと同じ公開範囲と読める人なら、順番が違っても何も書かない', async () => {
      const row = locked({ visibility: 'restricted', readers: [person('carol'), person('bob')] });
      const { decision } = await change(row, 'restricted', ['bob', 'carol']);
      expect(decision).toEqual({ kind: 'unchanged' });
    });

    it('いない人が 1 人でもいれば、公開範囲も読める人も変えずに user_not_found', async () => {
      const readers = ['bob', 'nobody', 'gone', 'nobody'];
      const { result, decision } = await change(locked(), 'restricted', readers);
      expect(result).toEqual({ kind: 'user_not_found', handles: ['nobody', 'gone'] });
      expect(decision).toEqual(result);
    });

    it('確かめた公開範囲・読める人・共同編集者のどれかがいまと違えば、何も書かずに target_changed', async () => {
      for (const confirmed of [
        { ...seen, visibility: 'public' as const },
        { ...seen, readers: [] },
        { ...seen, coEditors: ['dave', 'erin'] },
      ]) {
        const { result, decision } = await change(shared(), 'private', undefined, confirmed);
        expect(result.kind).toBe('target_changed');
        expect(decision).toEqual({ kind: 'target_changed' });
      }
      const { decision } = await change(shared(), 'private', undefined, seen);
      expect(decision).toMatchObject({ change: { readerIds: [], coEditorIds: [] } });
    });
  });

  describe('addReader', () => {
    const add = (deps: NoteDeps, viewer: Viewer = human, handle = 'bob') =>
      addReader(deps, viewer, 'n-1', handle, { publishedRevision: null });

    it('いま指定している人に足して、公開範囲の変更のイベントを記録し、書いたあとの下書きを返す（人も AI も）', async () => {
      for (const viewer of [human, agent]) {
        const { deps, drafts, onlyAccessChange } = withLocked(
          locked({ visibility: 'restricted', readers: [person('carol')] }),
        );
        expect(await add(deps, viewer)).toEqual({ kind: 'updated', draft: drafts.get('n-1') });
        expect(onlyAccessChange()).toEqual({
          kind: 'write',
          change: {
            visibility: 'restricted',
            readerIds: ['u-carol', 'u-bob'],
            coEditorIds: [],
            at,
            trash: null,
            share: null,
            events: [{ type: 'note.visibility_changed', noteId: 'n-1' }],
          },
        });
      }
    });

    it('もう足した人なら何も書かず、いない人は user_not_found', async () => {
      const added = withLocked(locked({ visibility: 'restricted', readers: [person('bob')] }));
      expect((await add(added.deps)).kind).toBe('updated');
      expect(added.onlyAccessChange()).toEqual({ kind: 'unchanged' });
      const missing = withLocked(locked({ visibility: 'restricted' }));
      expect(await add(missing.deps, human, 'nobody')).toEqual({
        kind: 'user_not_found',
        handles: ['nobody'],
      });
      expect(missing.onlyAccessChange()).toEqual({ kind: 'user_not_found', handles: ['nobody'] });
    });

    it('自分を足しても何も書かない', async () => {
      const { deps, onlyAccessChange } = withLocked(
        locked({ visibility: 'restricted', ownerId: 'u-bob' }),
      );
      expect((await add(deps, { ...human, userId: 'u-bob' })).kind).toBe('updated');
      expect(onlyAccessChange()).toEqual({ kind: 'unchanged' });
    });

    it('ほかの画面で公開範囲が指定した人だけでなくなったか、公開中の版が変わっていれば、足さずに target_changed', async () => {
      const revised = {
        number: 2,
        title: '',
        tags: [],
        emoji: null,
        aiGenerated: false,
        body: '見ていない行',
      };
      for (const row of [
        locked(),
        locked({ visibility: 'private' }),
        locked({ visibility: 'restricted', publishedRevision: revised }),
      ]) {
        const { deps, drafts, onlyAccessChange } = withLocked(row);
        expect(await add(deps)).toEqual({ kind: 'target_changed', current: drafts.get('n-1') });
        expect(onlyAccessChange()).toEqual({ kind: 'target_changed' });
      }
    });

    it('ノートがないか読めなければ not_found、持ち主でなければ forbidden（いない人を送っても）。指定された人も書き換えられない', async () => {
      const chosen: NoteForUpdate = {
        ...lockedPublished(),
        visibility: 'restricted',
        readers: [person('other')],
      };
      for (const [row, viewer, kind] of [
        ...deniedCases,
        [chosen, other, 'forbidden'] as const,
        [chosen, admin, 'not_found'] as const,
      ]) {
        const { deps, onlyAccessChange } = withLocked(row);
        expect(await add(deps, viewer, 'nobody')).toEqual({ kind });
        expect(onlyAccessChange()).toEqual({ kind });
      }
    });
  });

  describe('removeReader', () => {
    it('その人だけを外す（あとで無効になった人も）', async () => {
      const readers = [person('carol'), { ...person('gone'), disabled: true }];
      const { deps, onlyAccessChange } = withLocked(locked({ visibility: 'restricted', readers }));
      expect((await removeReader(deps, human, 'n-1', 'gone')).kind).toBe('updated');
      expect(onlyAccessChange()).toMatchObject({
        kind: 'write',
        change: {
          visibility: 'restricted',
          readerIds: ['u-carol'],
          events: [{ type: 'note.visibility_changed', noteId: 'n-1' }],
        },
      });
    });

    it('指定していない人なら、公開範囲によらず何も書かずにいまの下書きを返す', async () => {
      for (const visibility of ['public', 'restricted', 'private'] as const) {
        const { deps, drafts, onlyAccessChange } = withLocked(locked({ visibility }));
        expect(await removeReader(deps, agent, 'n-1', 'bob')).toEqual({
          kind: 'updated',
          draft: drafts.get('n-1'),
        });
        expect(onlyAccessChange()).toEqual({ kind: 'unchanged' });
      }
    });

    it('ノートがないか読めなければ not_found、持ち主でなければ forbidden', async () => {
      for (const [row, viewer, kind] of deniedCases) {
        const { deps, onlyAccessChange } = withLocked(row);
        expect(await removeReader(deps, viewer, 'n-1', 'bob')).toEqual({ kind });
        expect(onlyAccessChange()).toEqual({ kind });
      }
    });
  });

  it('ゴミ箱に移しても戻しても、指定した人は変えない', async () => {
    const row = { visibility: 'restricted', readers: [person('bob')] } as const;
    const kept = withLocked(locked({ ...row, readers: [...row.readers] }));
    await trashNote(
      kept.deps,
      human,
      'n-1',
      { version: 3, publishedRevision: null },
      (scope) => scope === trashScope(locked({ ...row, readers: [...row.readers] })),
    );
    expect(kept.onlyAccessChange()).toMatchObject({ change: { readerIds: ['u-bob'] } });
    const trashed = withLocked(locked({ ...row, readers: [...row.readers], deletedAt: at }));
    await restoreNote(trashed.deps, human, 'n-1', 1);
    expect(trashed.onlyAccessChange()).toMatchObject({ change: { readerIds: ['u-bob'] } });
  });

  describe('trashNote', () => {
    it('公開範囲はそのままでゴミ箱に移し、完全に消す予定の日時を 30 日後にして、ゴミ箱へ移したイベントを記録する（人も AI も）', async () => {
      for (const viewer of [human, agent]) {
        const { deps, onlyAccessChange } = withLocked(locked({ visibility: 'private' }));
        expect(
          await trashNote(
            deps,
            viewer,
            'n-1',
            { version: 3, publishedRevision: null },
            (scope) => scope === trashScope(locked({ visibility: 'private' })),
          ),
        ).toEqual({ kind: 'trashed' });
        expect(onlyAccessChange()).toEqual({
          kind: 'write',
          change: {
            visibility: 'private',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: { deletedAt: at, purgeAfter: new Date('2026-12-26T10:00:00+09:00') },
            share: null,
            events: [{ type: 'note.trashed', noteId: 'n-1' }],
          },
        });
      }
    });

    it('ノートがないか読めなければ not_found、持ち主でなければ forbidden で、何も書かない。ゴミ箱のノートは二度は移さない', async () => {
      for (const [row, viewer, kind] of deniedCases) {
        const { deps, onlyAccessChange } = withLocked(row);
        expect(
          await trashNote(
            deps,
            viewer,
            'n-1',
            { version: 3, publishedRevision: null },
            (scope) => scope === trashScope(locked({ visibility: 'private' })),
          ),
        ).toEqual({ kind });
        expect(onlyAccessChange()).toEqual({ kind });
      }
    });
  });

  describe('restoreNote', () => {
    it('ゴミ箱のノートを公開範囲はそのままで戻し、戻したイベントを記録して、戻したあとの下書きを返す（人も AI も）', async () => {
      for (const viewer of [human, agent]) {
        const { deps, drafts, onlyAccessChange } = withLocked(
          locked({ visibility: 'private', deletedAt: at }),
        );
        expect(await restoreNote(deps, viewer, 'n-1', 1)).toEqual({
          kind: 'restored',
          draft: drafts.get('n-1'),
        });
        expect(drafts.get('n-1')).toMatchObject({ visibility: 'private', deletedAt: null });
        expect(onlyAccessChange()).toEqual({
          kind: 'write',
          change: {
            visibility: 'private',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: null,
            share: null,
            events: [{ type: 'note.restored', noteId: 'n-1' }],
          },
        });
      }
    });

    it('ゴミ箱になければ、何も書かずにいまの下書きを返す', async () => {
      const { deps, drafts, onlyAccessChange } = withLocked(locked());
      expect(await restoreNote(deps, human, 'n-1', 1)).toEqual({
        kind: 'restored',
        draft: drafts.get('n-1'),
      });
      expect(onlyAccessChange()).toEqual({ kind: 'unchanged' });
    });

    it('持ち主でなければ、ゴミ箱にあってもなくても、公開ノートでも管理者でも not_found で、何も書かない（ゴミ箱にあることを明かさない）', async () => {
      const cases: [NoteForUpdate | null, Viewer][] = [
        [null, human],
        [locked({ deletedAt: at }), other],
        [locked({ deletedAt: at }), admin],
        [locked({ deletedAt: at }), adminToken],
        [locked(), other],
        [locked({ visibility: 'private' }), admin],
      ];
      for (const [row, viewer] of cases) {
        const { deps, onlyAccessChange } = withLocked(row);
        expect(await restoreNote(deps, viewer, 'n-1', 1)).toEqual({ kind: 'not_found' });
        expect(onlyAccessChange()).toEqual({ kind: 'not_found' });
      }
    });
  });

  describe('listTrash', () => {
    const trashedNote = (id: string, title: string): TrashedNote => ({
      id,
      number: 1,
      title,
      visibility: 'public',
      readers: [],
      coEditors: [],
      publishedRevision: null,
      trashGeneration: 1,
      deletedAt: at,
      purgeAfter: new Date('2026-12-26T10:00:00+09:00'),
    });

    it('リポジトリに持ち主として viewer のユーザー ID を渡し、そのゴミ箱のノートを返す。管理者でも自分のものだけ', async () => {
      for (const viewer of [human, agent, admin]) {
        const { deps, trashed, trashedBodies, trashQueries } = setup();
        trashedBodies.set('n-1', '本文');
        trashed.push(trashedNote('n-1', '題'));
        expect(await listTrash(deps, viewer)).toEqual([
          {
            note: trashed[0],
            provisionalTitle: null,
            opening: viewer.kind === 'session' ? '本文' : null,
          },
        ]);
        expect(trashQueries).toEqual([viewer.userId]);
      }
    });

    it('題のないノートには、下書きの一覧と同じ仮見出しを付ける。秘密情報のおそれがあれば付けない', async () => {
      const { deps, trashed, trashedBodies } = setup();
      for (const [i, body] of ['# 今日のメモ\n続き', '', '接続のメモ\nSECRET=abcd'].entries()) {
        const id = `n-${i}`;
        trashedBodies.set(id, body);
        trashed.push(trashedNote(id, ' '));
      }
      const items = await listTrash(deps, human);
      expect(items.map((item) => item.opening)).toEqual(['続き', null, null]);
      expect(items.map((item) => item.provisionalTitle)).toEqual(['今日のメモ', null, null]);
    });

    it.each([0, 1, 100, 101, 250])(
      '%i 件でも、本文を 100 件ずつ読み、どのノートにもその書き出しを付ける。読む間に消えたノートには付けない',
      async (count) => {
        const { deps, trashed, trashedBodies, bodyReads } = setup();
        for (let i = 0; i < count; i++) {
          if (i > 0) trashedBodies.set(`n-${i}`, `本文 ${i}`);
          trashed.push(trashedNote(`n-${i}`, '題'));
        }
        const items = await listTrash(deps, human);
        expect(items.map((item) => [item.note.id, item.opening])).toEqual(
          Array.from({ length: count }, (_, i) => [`n-${i}`, i > 0 ? `本文 ${i}` : null]),
        );
        expect(Math.max(0, ...bodyReads)).toBeLessThanOrEqual(100);
      },
    );
  });

  describe('purgeTrash', () => {
    it('いまの時刻を渡して、完全に消す予定の日時を過ぎたゴミ箱のノートを消し、消した数を返す。消したノートごとに完全削除のイベントを記録させる', async () => {
      const { deps, purges, purgedCount } = setup();
      expect(await purgeTrash(deps)).toBe(purgedCount);
      expect(purges).toEqual([{ now: at, events: [{ type: 'note.purged', noteId: 'n-purged' }] }]);
    });
  });

  describe('purgeNote', () => {
    it('viewer を持ち主として、ゴミ箱のノートを 1 件だけ完全に消し、ジョブと同じイベントを記録させる', async () => {
      const { deps, notePurges } = setup();
      expect(await purgeNote(deps, human, 'n-1', 1)).toBe(true);
      expect(notePurges).toEqual([
        { id: 'n-1', ownerId: 'u-owner', events: [{ type: 'note.purged', noteId: 'n-1' }] },
      ]);
    });

    it('自分のゴミ箱にないノートと、管理者でもほかの人のノートは消せず false', async () => {
      const { deps } = setup();
      expect(await purgeNote(deps, human, 'n-2', 1)).toBe(false);
      expect(await purgeNote(deps, admin, 'n-1', 1)).toBe(false);
    });
  });
});

describe('版の履歴と復元', () => {
  const sessionStartedAt = new Date('2026-11-26T09:00:00+09:00');
  const lastEditedAt = new Date('2026-11-26T09:30:00+09:00');
  const session = { editorId: human.userId, startedAt: sessionStartedAt, lastEditedAt };

  const revision = (number: number, over: Partial<Revision> = {}): Revision => ({
    number,
    title: `${number} の題`,
    tags: [],
    emoji: null,
    aiGenerated: false,
    relations: [],
    agentRevision: null,
    body: `${number} の本文`,
    author: { id: human.userId, handle: 'owner', displayName: '持ち主', disabled: false },
    authorType: 'human',
    trigger: 'idle',
    charsAdded: 0,
    charsRemoved: 0,
    startedAt: sessionStartedAt,
    endedAt: lastEditedAt,
    createdAt: at,
    ...over,
  });

  describe('編集セッションのモデルと実装', () => {
    const actors = { owner: human, coEditor: { ...human, userId: 'u-bob' }, agent };
    const id = 'n-1';
    const serverFields = ['note', 'revisions', 'published'] as const;
    const server = (state: State) => serverFields.map((field) => state[field]);
    // 別のタブの状態が違っても、操作とサーバーの前後の状態が同じなら一度だけ照合する。
    const key: CaseKey<State, SessionStep> = {
      before: ['now', 'writes', ...serverFields],
      operation: (step) => step.operation,
      after: serverFields,
    };

    // モデルの2分の無操作と3分の継続を、それぞれ実装の10分と60分に対応させる。
    function openSession({ note, now }: State) {
      if (note.editor === null || note.sessionStartedAt === null) return null;
      const ago = (minute: number, scale: number) =>
        new Date(at.getTime() - (now - minute) * scale);
      const idle = defaultRevisionSettings.idleMs / IDLE_MINUTES;
      return {
        editorId: actors[note.editor].userId,
        startedAt: ago(
          note.sessionStartedAt,
          note.lastEditedAt === null
            ? idle
            : defaultRevisionSettings.maxSessionMs / MAX_SESSION_MINUTES,
        ),
        lastEditedAt: note.lastEditedAt === null ? null : ago(note.lastEditedAt, idle),
      };
    }

    async function checkSession(before: State, op: SessionOperation, after: State) {
      const { note, revisions, published } = before;
      const count = revisions.length;
      const session = openSession(before);
      const viewer = 'actor' in op ? actors[op.actor] : human;
      const body = String(note.body);
      const saved = published === null ? null : revisions.indexOf(published) + 1;
      const row = locked({
        body,
        version: note.version,
        session,
        coEditors: [person('bob')],
        latestRevision: count
          ? {
              id: `r-${count}`,
              number: count,
              body: String(revisions.at(-1)),
              authorType: op.kind === 'revert' ? 'agent' : 'human',
              agentRevision: op.kind === 'revert' ? count : null,
            }
          : null,
        publishedRevision:
          saved === null
            ? null
            : {
                id: `r-${saved}`,
                number: saved,
                authorType: op.kind === 'revert' ? 'agent' : 'human',
                title: '前のタイトル',
                body: String(published),
                tags: [],
                emoji: null,
                aiGenerated: false,
              },
      });
      const s = setup();
      s.lockedRows.set(id, row);
      s.drafts.set(
        id,
        draft({
          title: row.title,
          body,
          version: note.version,
          publishedRevision: saved,
          coEditors: row.coEditors,
        }),
      );
      if (session) s.listed.push({ noteId: id, session });
      const { deps } = s;
      const publish = (version: number) =>
        publishNote(deps, viewer, id, version, {
          publishedRevision: saved,
          visibility: 'public',
          readers: [],
        });
      const save = (version: number) =>
        updateNote(deps, viewer, id, version, { body: String(before.writes + 1) });
      // モデルの本文番号は書き換えの通し番号。復元では版に残った実際の本文を比べる。
      const restore = (version: number) => {
        s.revisions.set(id, [revision(1, { title: row.title, body: String(revisions[0]) })]);
        return restoreRevision(deps, viewer, id, 1, version);
      };
      const nextCount = after.revisions.length;
      const closedRevision = (trigger: RevisionTrigger | null, number: number) =>
        number === count
          ? null
          : {
              number,
              authorType: 'human',
              authorId: session?.editorId,
              tokenId: null,
              trigger,
              startedAt: session?.startedAt,
              endedAt: session?.lastEditedAt,
            };
      switch (op.kind) {
        case 'refused':
          expect((await save(op.version)).kind).toBe('being_edited');
          expect(s.onlyDecision()).toEqual({ kind: 'being_edited' });
          expect((await publish(op.version)).kind).toBe('being_edited');
          expect(s.onlyPublication()).toEqual({ kind: 'being_edited' });
          if (count) {
            expect((await restore(op.version)).kind).toBe('being_edited');
            expect(s.decisions.map((d) => d.kind)).toEqual(['being_edited', 'being_edited']);
          }
          return;
        case 'worker':
        case 'takeover': {
          if (op.kind === 'worker') {
            expect(await closeIdleSessions(deps)).toBe(op.reason === null ? 0 : 1);
            if (op.reason === null) {
              expect(s.closed.size).toBe(0);
              return;
            }
          } else {
            expect((await takeOverEditing(deps, actors[op.actor], id, 1)).kind).toBe('taken_over');
          }
          const closing = s.closed.get(id);
          expect(closing).toMatchObject({
            revision: closedRevision(op.kind === 'worker' ? op.reason : 'interrupted', nextCount),
            next:
              after.note.editor === null
                ? null
                : { editorId: actors[after.note.editor].userId, startedAt: at },
          });
          return;
        }
        case 'publish': {
          expect((await publish(op.version)).kind).toBe(op.result);
          const decision = s.onlyPublication();
          if (op.result === 'conflict') expect(decision).toEqual({ kind: 'conflict' });
          else
            expect(decision).toMatchObject({
              kind: 'publish',
              publication: {
                revision: closedRevision('publish', nextCount),
                renderedHtml: `<p>${after.published}</p>`,
              },
            });
          return;
        }
        case 'save': {
          expect((await save(op.version)).kind).toBe(op.result);
          if (op.result === 'conflict') {
            expect(s.onlyDecision()).toEqual({ kind: 'conflict' });
            return;
          }
          break;
        }
        case 'restore':
          if (op.version !== note.version) {
            expect(server(after)).toEqual(server(before));
            expect((await restore(op.version)).kind).toBe('conflict');
            expect(s.onlyDecision()).toEqual({ kind: 'conflict' });
            return;
          }
          if (revisions[0] === note.body) {
            expect(server(after)).toEqual(server(before));
            expect((await restore(op.version)).kind).toBe('unchanged');
            expect(s.onlyDecision()).toEqual({ kind: 'unchanged' });
            return;
          }
          expect((await restore(op.version)).kind).toBe('restored');
          break;
        case 'revert': {
          // モデルは版の書き手を保存しない。全版を同じトークンが書いた場合を具体化する。
          deps.notes.listTokenWrites = async () => [
            {
              id,
              number: 1,
              updatedAt: at,
              title: row.title,
              createdByType: 'human',
              editing: false,
              latestRevision: count,
              revisionBefore: null,
              beforeMoved: false,
              restoredSince: false,
              draftAsBefore: false,
              publishedRevision: saved,
              publishedAsBefore: false,
            },
          ];
          const result = await revertTokenWrites(
            { ...deps, tokens: { findName: async () => 'agent' } },
            human,
            't-1',
            null,
          );
          expect(result?.map((r) => r.action)).toEqual(['restore']);
          break;
        }
      }
      const expectedBody =
        op.kind === 'restore'
          ? String(revisions[0])
          : op.kind === 'revert'
            ? ''
            : String(after.note.body);
      const history =
        after.note.editor !== null
          ? {
              kind: 'autosave',
              session: {
                editorId: actors[after.note.editor].userId,
                startedAt: session?.startedAt ?? at,
              },
            }
          : {
              kind: 'standalone',
              interrupted: closedRevision('interrupted', nextCount - 1),
              revision: {
                number: nextCount,
                trigger: op.kind === 'save' ? 'agent' : 'restore',
                authorId: viewer.userId,
                authorType: viewer.kind === 'token' ? 'agent' : 'human',
                tokenId: viewer.kind === 'token' ? viewer.tokenId : null,
                startedAt: at,
                endedAt: at,
              },
            };
      expect(s.onlyDecision()).toMatchObject({
        kind: 'write',
        update: {
          body: expectedBody,
          title: op.kind === 'revert' ? '' : row.title,
          version: after.note.version,
          at,
          history,
        },
      });
    }

    it.each([samePerson, twoPeople])(
      '生成した編集セッションを全探索の上限を超えて照合する（2つ目のタブは $tab2）',
      { timeout: 60_000 },
      async (people) => {
        const extended = inject('extendedSession');
        const maxLength = extended ? 192 : 96;
        const spec = revisionSessionSpec(correctRules, people, modelCloseReason, {
          minutes: maxLength,
          writes: maxLength,
        });
        let exceededBothLimits = false;
        await fc.assert(
          fc.asyncProperty(fc.array(fc.nat(255), { maxLength, size: 'max' }), async (choices) => {
            let state = spec.init;
            const trace: string[] = [];
            for (const choice of choices) {
              const steps = spec.next(state);
              const step = steps[choice % steps.length];
              if (!step) throw new Error('選べる操作がない');
              trace.push(step.label);
              try {
                if (step.broken?.length) throw new Error(step.broken.join(', '));
                for (const [name, holds] of Object.entries(spec.invariants)) {
                  if (!holds(step.state)) throw new Error(name);
                }
                if (step.operation) await checkSession(state, step.operation, step.state);
              } catch (cause) {
                throw new Error(trace.join('\n'), { cause });
              }
              state = step.state;
            }
            exceededBothLimits ||= state.now > MAX_MINUTES && state.writes > MAX_WRITES;
          }),
          { seed: 20261229, numRuns: extended ? 500 : 100 },
        );
        expect(exceededBothLimits).toBe(true);
      },
    );

    describe.each([samePerson, twoPeople])(
      '編集セッションの全操作を照合する（2つ目のタブは $tab2）',
      (people) => {
        const kindOf = ({ operation }: SessionStep) =>
          operation?.kind === 'worker' ? (operation.reason ?? 'fresh') : operation?.kind;
        const kinds = [
          'save',
          'publish',
          'restore',
          'revert',
          'fresh',
          'idle',
          'max_duration',
          ...(people.tab2 === 'coEditor' ? ['takeover', 'refused'] : []),
        ];
        let cases: Case<State, SessionStep>[] = [];

        // 探索と照合を 1 件のテストで行うと、CPU の割り当てが少ない環境で時間の上限に届く
        beforeAll(() => {
          cases = collectCases(revisionSessionSpec(correctRules, people, modelCloseReason), key);
        }, 120_000);
        // 数万件の状態を、残りのテストの間も持ち続けない
        afterAll(() => {
          cases = [];
        });

        it('照合する操作の種類に、過不足がない', () => {
          expect(new Set(cases.map(([, step]) => kindOf(step)))).toEqual(new Set(kinds));
        });

        it.each(kinds)('%s', { timeout: 120_000 }, async (kind) => {
          const found = cases.filter(([, step]) => kindOf(step) === kind);
          expect(found.length).toBeGreaterThan(0);
          await conform(found, async (before, step) => {
            if (!step.operation) throw new Error('照合する操作がない');
            await checkSession(before, step.operation, step.state);
          });
        });
      },
    );
  });

  const summary = ({ body, tags, emoji, aiGenerated, relations, ...rest }: Revision) => rest;

  /**
   * 版 1〜3 を持ち、版 2 を公開しているノート n-1。ロックして読む行は版 3 と同じ下書き。
   * 版 1 は公開しなかった作業途中の版で、ほかの人に見せたのは版 2 だけ（文字数は 1 つ前に見せた版と比べて足した 5 文字）。
   * access で公開範囲やゴミ箱を変え、published が false ならまだ公開していない
   */
  const withHistory = (
    access: Partial<Pick<NoteDraft, 'visibility' | 'deletedAt'>> = {},
    { published = true }: { published?: boolean } = {},
  ) => {
    const s = setup();
    const history = [
      revision(1),
      revision(2),
      revision(3, { authorType: 'agent', trigger: 'agent' }),
    ];
    s.revisions.set('n-1', history);
    s.drafts.set(
      'n-1',
      draft({
        ...access,
        title: '3 の題',
        body: '3 の本文',
        publishedRevision: published ? 2 : null,
      }),
    );
    if (published) {
      s.stored.set('n-1', note({ ...access, revision: 2 }));
      s.shared.set('n-1', new Map([[2, { added: 5, removed: 0 }]]));
    }
    s.lockedRows.set(
      'n-1',
      locked({
        ...access,
        title: '3 の題',
        body: '3 の本文',
        latestRevision: {
          id: 'r-3',
          number: 3,
          body: '3 の本文',
          authorType: 'agent',
          agentRevision: 3,
        },
        publishedRevision: published
          ? {
              number: 2,
              title: '2 の題',
              tags: [],
              emoji: null,
              aiGenerated: false,
              body: '2 の本文',
            }
          : null,
      }),
    );
    return { ...s, history };
  };

  describe('listRevisions', () => {
    it('本人には、公開中の版より新しい版もすべて、番号の大きい順に公開中の版の番号とともに返す（画面でもトークンでも、非公開でも、未公開でも）', async () => {
      for (const viewer of [human, agent]) {
        const { deps, history } = withHistory({ visibility: 'private' });
        expect(await listRevisions(deps, viewer, 'n-1')).toEqual({
          publishedRevision: 2,
          revisions: history.toReversed().map(summary),
        });
        const unpublished = withHistory({}, { published: false });
        expect(await listRevisions(unpublished.deps, viewer, 'n-1')).toEqual({
          publishedRevision: null,
          revisions: unpublished.history.toReversed().map(summary),
        });
      }
    });

    it('ほかの人には、ノートを読めれば、ほかの人に見せた版だけを 1 つ前に見せた版と比べた文字数で返す。管理者も同じ', async () => {
      for (const viewer of [other, admin, adminToken]) {
        const { deps, history } = withHistory();
        expect(await listRevisions(deps, viewer, 'n-1')).toEqual({
          publishedRevision: 2,
          revisions: [{ ...summary(history[1] as Revision), charsAdded: 5, charsRemoved: 0 }],
        });
      }
    });

    it('ノートを読めなければ null（ないノート、まだ公開していない他人のノート、他人の非公開ノートは管理者でも、ゴミ箱のノートは本人にも）', async () => {
      const cases: [ReturnType<typeof withHistory>, Viewer][] = [
        [withHistory({}, { published: false }), other],
        [withHistory({ visibility: 'private' }), other],
        [withHistory({ visibility: 'private' }), admin],
        [withHistory({ deletedAt: at }), human],
        [withHistory({ deletedAt: at }), other],
      ];
      for (const [{ deps }, viewer] of cases) {
        expect(await listRevisions(deps, viewer, 'n-1')).toBeNull();
      }
      expect(await listRevisions(setup().deps, human, 'n-1')).toBeNull();
    });
  });

  describe('指定した人だけのノート', () => {
    /** 版 1 と 2 を公開ノートとして見せたあと、指定した人だけにしたノート */
    const chosen = () => {
      const s = withHistory({ visibility: 'restricted' });
      s.stored.set(
        'n-1',
        note({ visibility: 'restricted', readerIds: [other.userId], revision: 2 }),
      );
      s.shared.set(
        'n-1',
        new Map([
          [1, { added: 5, removed: 0 }],
          [2, { added: 1, removed: 1 }],
        ]),
      );
      return s;
    };

    it('指定された人には公開中の版だけを、前の版があることを明かさない文字数で返す', async () => {
      const { deps, history } = chosen();
      const shown = { ...(history[1] as Revision), charsAdded: 4, charsRemoved: 0 };
      expect(await listRevisions(deps, other, 'n-1')).toEqual({
        publishedRevision: 2,
        revisions: [summary(shown)],
      });
      expect(await getRevision(deps, other, 'n-1', 2, null)).toEqual({
        revision: shown,
        diff: null,
      });
      expect(await getRevision(deps, other, 'n-1', 1, null)).toBeNull();
      expect(await getRevision(deps, other, 'n-1', 3, null)).toBeNull();
      expect(await getRevision(deps, other, 'n-1', 2, 1)).toBeNull();
    });

    it('本人にはすべての版を返し、指定していない人には管理者でも返さない', async () => {
      const { deps, history } = chosen();
      expect((await listRevisions(deps, human, 'n-1'))?.revisions).toHaveLength(history.length);
      for (const viewer of [admin, adminToken]) {
        expect(await listRevisions(deps, viewer, 'n-1')).toBeNull();
        expect(await getRevision(deps, viewer, 'n-1', 2, null)).toBeNull();
      }
    });
  });

  describe('getRevision', () => {
    it('本人は、公開中の版より新しい版も全文を読める', async () => {
      const { deps, history } = withHistory();
      expect(await getRevision(deps, human, 'n-1', 3, null)).toEqual({
        revision: history[2],
        diff: null,
      });
    });

    it('ほかの人は、ほかの人に見せた版だけを一覧と同じ文字数で読め、見せていない版は公開中の版より古くても新しくても、ないときと同じく null。管理者も同じ', async () => {
      for (const viewer of [other, admin, adminToken]) {
        const { deps, history } = withHistory();
        expect(await getRevision(deps, viewer, 'n-1', 2, null)).toEqual({
          revision: { ...history[1], charsAdded: 5, charsRemoved: 0 },
          diff: null,
        });
        expect(await getRevision(deps, viewer, 'n-1', 1, null)).toBeNull();
        expect(await getRevision(deps, viewer, 'n-1', 3, null)).toBeNull();
      }
    });

    it('ない版と、読めないノートの版は null', async () => {
      expect(await getRevision(withHistory().deps, human, 'n-1', 9, null)).toBeNull();
      const hidden = withHistory({ visibility: 'private' });
      expect(await getRevision(hidden.deps, other, 'n-1', 1, null)).toBeNull();
      const trashed = withHistory({ deletedAt: at });
      expect(await getRevision(trashed.deps, human, 'n-1', 1, null)).toBeNull();
    });

    it('差分を求めると、比べる版からこの版への行ごとの差分を、比べる版の番号と題とともに添える', async () => {
      const { deps, revisions, shared } = withHistory();
      revisions.set('n-1', [
        revision(1, { title: '最初の題', body: '残る行\n消す行' }),
        revision(2, { body: '残る行\n足した行' }),
      ]);
      shared.set(
        'n-1',
        new Map([
          [1, { added: 6, removed: 0 }],
          [2, { added: 4, removed: 3 }],
        ]),
      );
      expect(await getRevision(deps, other, 'n-1', 2, 1)).toMatchObject({
        revision: { number: 2 },
        diff: {
          base: 1,
          title: '最初の題',
          lines: [
            { op: 'equal', text: '残る行' },
            { op: 'delete', text: '消す行' },
            { op: 'insert', text: '足した行' },
          ],
        },
      });
    });

    it('比べる版がないか、読めない版（ほかの人には、見せていない版）なら null', async () => {
      const { deps } = withHistory();
      expect(await getRevision(deps, human, 'n-1', 3, 9)).toBeNull();
      expect(await getRevision(deps, other, 'n-1', 2, 3)).toBeNull();
      expect(await getRevision(deps, other, 'n-1', 2, 1)).toBeNull();
      expect(await getRevision(deps, human, 'n-1', 2, 1)).toMatchObject({ diff: { base: 1 } });
    });
  });

  describe('restoreRevision', () => {
    const writtenUpdate = (decision: NoteUpdateDecision) => {
      if (decision.kind !== 'write') throw new Error(`書いていない: ${decision.kind}`);
      return decision.update;
    };

    it('本人は、版の題・タグ・本文を下書きに書いてバージョン番号を上げ、戻した内容で restore の人の版を最新の版の次の番号で作る。公開はしない', async () => {
      const { deps, drafts, onlyDecision, revisions } = withHistory();
      revisions.set('n-1', [
        revision(1, {
          title: '戻す題',
          tags: ['戻すタグ'],
          emoji: '📘',
          aiGenerated: true,
          body: '戻す本文\n二行目',
          relations: [relation],
        }),
      ]);
      const result = await restoreRevision(deps, human, 'n-1', 1, 3);
      expect(result).toEqual({ kind: 'restored', draft: drafts.get('n-1') });
      const update = writtenUpdate(onlyDecision());
      expect(update).toEqual({
        version: 4,
        title: '戻す題',
        tags: ['戻すタグ'],
        emoji: '📘',
        aiGenerated: true,
        body: '戻す本文\n二行目',
        relations: [relation],
        filesWrittenBy: null,
        at,
        history: {
          kind: 'standalone',
          interrupted: null,
          revision: {
            id: expect.any(String),
            number: 4,
            authorId: 'u-owner',
            authorType: 'human',
            tokenId: null,
            startedAt: at,
            endedAt: at,
            // 戻す前の下書き（3 の本文）と比べる。空白は数えない
            charsAdded: 7,
            charsRemoved: 4,
            trigger: 'restore',
            agentRevision: null,
          },
        },
        events: [
          {
            type: 'note.revision_created',
            noteId: 'n-1',
            revisionId: update.history.kind === 'standalone' ? update.history.revision.id : '',
          },
        ],
      });
      expect(update).not.toHaveProperty('renderedHtml');
    });

    it('編集中のセッションがあれば、戻す前の下書きで interrupted の人の版を作って閉じてから、戻した版を作る', async () => {
      const { deps, lockedRows, onlyDecision } = withHistory();
      lockedRows.set(
        'n-1',
        locked({
          body: '3 の本文\n書きかけ',
          session,
          latestRevision: {
            id: 'r-3',
            number: 3,
            body: '3 の本文',
            authorType: 'agent',
            agentRevision: 3,
          },
        }),
      );
      await restoreRevision(deps, human, 'n-1', 1, 3);
      const update = writtenUpdate(onlyDecision());
      expect(update.history).toMatchObject({
        kind: 'standalone',
        interrupted: {
          number: 4,
          authorType: 'human',
          tokenId: null,
          startedAt: sessionStartedAt,
          endedAt: lastEditedAt,
          // 前の版と比べて「書きかけ」の 4 文字が増えた
          charsAdded: 4,
          charsRemoved: 0,
          trigger: 'interrupted',
        },
        revision: { number: 5, authorType: 'human', trigger: 'restore' },
      });
      if (update.history.kind !== 'standalone' || update.history.interrupted === null) {
        throw new Error('割り込みの版がない');
      }
      expect(update.events.map((e) => e.type === 'note.revision_created' && e.revisionId)).toEqual([
        update.history.interrupted.id,
        update.history.revision.id,
      ]);
    });

    it('トークン（AI）で戻すと、戻した版は AI の版で、使ったトークンを記録する', async () => {
      const { deps, onlyDecision } = withHistory();
      await restoreRevision(deps, agent, 'n-1', 1, 3);
      expect(writtenUpdate(onlyDecision()).history).toMatchObject({
        revision: { authorType: 'agent', tokenId: 't-1', trigger: 'restore' },
      });
    });

    it('下書きの題・タグ・本文が戻す版と同じなら、セッションが開いていても何も書かずに unchanged でいまの下書きを返す', async () => {
      const { deps, drafts, lockedRows, onlyDecision } = withHistory();
      lockedRows.set(
        'n-1',
        locked({
          title: '1 の題',
          body: '1 の本文',
          session,
        }),
      );
      expect(await restoreRevision(deps, human, 'n-1', 1, 3)).toEqual({
        kind: 'unchanged',
        draft: drafts.get('n-1'),
      });
      expect(onlyDecision()).toEqual({ kind: 'unchanged' });
    });

    it('題・タグ・絵文字・AI 生成の印・本文・関係の 1 つでも違えば戻す', async () => {
      for (const row of [
        { title: '1 の題', body: '違う本文' },
        { title: '違う題', body: '1 の本文' },
        { title: '1 の題', tags: ['違うタグ'], emoji: null, aiGenerated: false, body: '1 の本文' },
        { title: '1 の題', emoji: '📘', body: '1 の本文' },
        { title: '1 の題', aiGenerated: true, body: '1 の本文' },
        { title: '1 の題', body: '1 の本文', relations: [relation] },
      ]) {
        const { deps, lockedRows, onlyDecision } = withHistory();
        lockedRows.set('n-1', locked(row));
        expect(await restoreRevision(deps, human, 'n-1', 1, 3)).toMatchObject({ kind: 'restored' });
        expect(writtenUpdate(onlyDecision())).toMatchObject({
          title: '1 の題',
          tags: [],
          emoji: null,
          aiGenerated: false,
          body: '1 の本文',
          relations: [],
        });
      }
    });

    it('ない版なら not_found で、何も書かない', async () => {
      const { deps, onlyDecision } = withHistory();
      expect(await restoreRevision(deps, human, 'n-1', 9, 3)).toEqual({ kind: 'not_found' });
      expect(onlyDecision()).toEqual({ kind: 'not_found' });
    });

    it('ノートがないか読めなければ not_found、読めても持ち主でなければ forbidden で、何も書かない（管理者も、ゴミ箱のノートは本人にも）', async () => {
      const cases: [Partial<NoteForUpdate> | null, Viewer, 'not_found' | 'forbidden'][] = [
        [null, human, 'not_found'],
        [{ visibility: 'private' }, other, 'not_found'],
        [{ visibility: 'private' }, admin, 'not_found'],
        [{ deletedAt: at }, human, 'not_found'],
        [{ deletedAt: at }, agent, 'not_found'],
        [{}, other, 'not_found'],
        [lockedPublished(), other, 'forbidden'],
        [lockedPublished(), admin, 'forbidden'],
        [lockedPublished(), adminToken, 'forbidden'],
      ];
      for (const [row, viewer, kind] of cases) {
        const { deps, lockedRows, onlyDecision } = withHistory();
        if (row === null) lockedRows.delete('n-1');
        else lockedRows.set('n-1', locked(row));
        expect(await restoreRevision(deps, viewer, 'n-1', 1, 3)).toEqual({ kind });
        expect(onlyDecision()).toEqual({ kind });
      }
    });
  });
});

describe('共同編集者が交代で書く', () => {
  const bob: SessionViewer = { kind: 'session', userId: 'u-bob', role: 'member' };
  const startedAt = new Date('2026-11-26T09:50:00+09:00');
  const lastEditedAt = new Date('2026-11-26T09:55:00+09:00');
  const sessionOf = (viewer: Viewer) => ({ editorId: viewer.userId, startedAt, lastEditedAt });

  const withLocked = (over: Partial<NoteForUpdate>) => {
    const s = setup();
    const row = locked({ coEditors: [person('bob')], ...over });
    const { version, body, coEditors, visibility } = row;
    s.lockedRows.set('n-1', row);
    s.drafts.set('n-1', draft({ version, body, coEditors, visibility }));
    return s;
  };
  const target = { visibility: 'public', publishedRevision: null, readers: [] } as const;

  it('共同編集者は、まだ公開していないノートの下書きも読めて書け、区切った版はその人のものになる', async () => {
    const { deps, onlyDecision } = withLocked({});
    expect(await getDraft(deps, bob, 'n-1')).not.toBeNull();
    expect((await updateNote(deps, bob, 'n-1', 3, { body: '追記' })).kind).toBe('updated');
    expect(onlyDecision()).toMatchObject({
      update: { history: { kind: 'autosave', session: { editorId: 'u-bob', startedAt: at } } },
    });

    const written = withLocked({ body: '追記', session: sessionOf(bob) });
    const published = await publishNote(written.deps, bob, 'n-1', 3, { ...target, readers: [] });
    expect(published.kind).toBe('published');
    expect(written.onlyPublication()).toMatchObject({
      publication: { revision: { authorId: 'u-bob' } },
    });

    const interrupted = withLocked({ body: '追記', session: sessionOf(bob) });
    const bobsAgent: Viewer = { ...agent, userId: 'u-bob' };
    await updateNote(interrupted.deps, bobsAgent, 'n-1', 3, { body: 'AI の追記' });
    expect(interrupted.onlyDecision()).toMatchObject({
      update: {
        history: {
          kind: 'standalone',
          interrupted: { authorId: 'u-bob', authorType: 'human', trigger: 'interrupted' },
          revision: { authorId: 'u-bob', authorType: 'agent' },
        },
      },
    });
  });

  it('画像の縦横は、上げた人が書き入れたものなら、共同編集者が公開しても付ける。共同編集者が ID を書き入れただけなら付けない', async () => {
    const body = '![](/files/f-owner/)';
    for (const [writerId, img] of [
      ['u-owner', '<img width="640">'],
      ['u-bob', '<img>'],
    ] as const) {
      const s = withLocked({ body });
      s.attachmentWriters.push({ attachmentId: 'f-owner', writerId });
      await publishNote(s.deps, bob, 'n-1', 3, { ...target, readers: [] });
      expect(s.onlyPublication()).toMatchObject({
        publication: { renderedHtml: `<p>${img}</p>` },
      });
    }
  });

  it('公開するときの内部リンクは、公開する人と、書いたことのある人の全員に読めるノートに解決する（だれかの非公開ノートがあるかを、ほかの人が引き出せない）', async () => {
    for (const viewer of [human, bob]) {
      const s = withLocked({ body: '[[持ち主のメモ]]', session: sessionOf(viewer) });
      // 外した人（carol）が書いた分も下書きに残っている
      s.writers.push('u-owner', 'u-carol');
      const opened = s.drafts.get('n-1');
      if (opened) {
        const editor = person(viewer.userId.replace('u-', ''));
        s.drafts.set('n-1', {
          ...opened,
          editing: { generation: 1, editor, startedAt, lastEditedAt },
        });
      }
      const result = await publishNote(s.deps, viewer, 'n-1', 3, { ...target, readers: [] });
      expect(result.kind).toBe('published');
      expect(s.resolveQueries).toMatchObject([
        { readableBy: viewer.userId, writers: ['u-owner', 'u-carol', viewer.userId] },
      ]);
    }
  });

  it('ほかの人が編集している間は、書く・戻す・公開するのどれも、版が合っていても合わなくても being_edited で何も書かない', async () => {
    const pairs: [Viewer, Viewer][] = [
      [human, bob],
      [agent, bob],
      [bob, human],
    ];
    for (const [viewer, editor] of pairs) {
      for (const version of [3, 2]) {
        const { deps, drafts } = withLocked({ session: sessionOf(editor) });
        const current = drafts.get('n-1');
        expect(await updateNote(deps, viewer, 'n-1', version, { body: 'x' })).toEqual({
          kind: 'being_edited',
          current,
        });
        expect(await restoreRevision(deps, viewer, 'n-1', 1, version)).toEqual({
          kind: 'being_edited',
          current,
        });
        expect(
          await publishNote(deps, viewer, 'n-1', version, { ...target, readers: [] }),
        ).toMatchObject({ kind: 'being_edited', current });
      }
    }
  });

  it('共同編集者は、公開範囲・読める人・共同編集者を変えられず、ゴミ箱にも移せない。持ち主は、だれが編集していても変えられる', async () => {
    const operations = (deps: NoteDeps, viewer: Viewer) => [
      changeVisibility(
        deps,
        viewer,
        'n-1',
        { visibility: 'restricted' },
        { publishedRevision: null },
      ),
      removeReader(deps, viewer, 'n-1', 'carol'),
      addCoEditor(deps, viewer, 'n-1', 'bob'),
      removeCoEditor(deps, viewer, 'n-1', 'bob'),
      trashNote(
        deps,
        viewer,
        'n-1',
        { version: 3, publishedRevision: null },
        (scope) => scope === trashScope(locked({ coEditors: [person('bob')] })),
      ),
    ];
    const open = { session: sessionOf(bob) };
    // まだ公開していないノートも、下書きを読める共同編集者には、ないノートとは答えない
    for (const row of [open, { ...lockedPublished(), ...open, coEditors: [person('bob')] }]) {
      for (const result of await Promise.all(operations(withLocked(row).deps, bob))) {
        expect(result).toEqual({ kind: 'forbidden' });
      }
    }
    for (const result of await Promise.all(operations(withLocked(open).deps, human))) {
      expect(['updated', 'trashed']).toContain(result.kind);
    }
  });

  it('非公開にすると共同編集者をなくし、ほかの公開範囲に変えても残す', async () => {
    for (const [visibility, coEditorIds] of [
      ['private', []],
      ['restricted', ['u-bob']],
    ] as const) {
      const { deps, onlyAccessChange } = withLocked({});
      await changeVisibility(deps, human, 'n-1', { visibility }, { publishedRevision: null });
      expect(onlyAccessChange()).toMatchObject({ change: { visibility, coEditorIds } });
    }
  });

  it('足せるのは非公開でないノートに、有効な人だけ。もう足した人と持ち主なら何も書かない', async () => {
    const add = async (over: Partial<NoteForUpdate>, handle: string) => {
      const { deps, onlyAccessChange } = withLocked(over);
      const { kind } = await addCoEditor(deps, human, 'n-1', handle);
      return [kind, onlyAccessChange()];
    };
    const unchanged = { kind: 'unchanged' };
    expect(await add({ coEditors: [], readers: [person('carol')] }, 'bob')).toEqual([
      'updated',
      expect.objectContaining({
        change: expect.objectContaining({ coEditorIds: ['u-bob'], readerIds: ['u-carol'] }),
      }),
    ]);
    expect(await add({}, 'bob')).toEqual(['updated', unchanged]);
    expect(await add({}, 'nobody')).toEqual([
      'user_not_found',
      { kind: 'user_not_found', handles: ['nobody'] },
    ]);
    expect(await add({ visibility: 'private', coEditors: [] }, 'bob')).toEqual([
      'target_changed',
      { kind: 'target_changed' },
    ]);
  });

  describe('takeOverEditing', () => {
    it('編集していた人の分をその人の interrupted の版にして閉じ、引き継いだ人のセッションを開く', async () => {
      const { deps, closed } = withLocked({ body: '追記した本文', session: sessionOf(bob) });
      expect((await takeOverEditing(deps, human, 'n-1', 1)).kind).toBe('taken_over');
      const closing = closed.get('n-1');
      expect(closing).toMatchObject({
        revision: { authorId: 'u-bob', trigger: 'interrupted', number: 3, endedAt: lastEditedAt },
        next: { editorId: 'u-owner', startedAt: at },
        events: [{ type: 'note.revision_created', revisionId: closing?.revision?.id }],
      });
    });

    it('引き継いだ人がまだ書いていなければ、もう一度引き継いでも、時間で閉じても、版を作らない', async () => {
      const unwritten = { ...sessionOf(human), lastEditedAt: null };
      const again = withLocked({ session: unwritten });
      await takeOverEditing(again.deps, bob, 'n-1', 1);
      expect(again.closed.get('n-1')).toMatchObject({
        revision: null,
        next: { editorId: 'u-bob' },
        events: [],
      });

      const idle = withLocked({ session: unwritten });
      idle.listed.push({ noteId: 'n-1', session: unwritten });
      expect(await closeIdleSessions(idle.deps)).toBe(1);
      expect(idle.closed.get('n-1')).toMatchObject({ revision: null, next: null, events: [] });
    });

    it('だれも編集していないか自分が編集していれば、何も書かずにいまの下書きを返す', async () => {
      for (const session of [null, sessionOf(human)]) {
        const { deps, drafts, closed } = withLocked({ session });
        expect(await takeOverEditing(deps, human, 'n-1', 1)).toEqual({
          kind: 'taken_over',
          draft: drafts.get('n-1'),
        });
        expect(closed.size).toBe(0);
      }
    });

    it('書けない人は引き継げない', async () => {
      const { deps, closed } = withLocked({ session: sessionOf(human) });
      expect(await takeOverEditing(deps, other, 'n-1', 1)).toEqual({ kind: 'not_found' });
      const readable = withLocked({ ...lockedPublished(), session: sessionOf(human) });
      expect(await takeOverEditing(readable.deps, other, 'n-1', 1)).toEqual({ kind: 'forbidden' });
      expect(closed.size).toBe(0);
    });
  });
});
