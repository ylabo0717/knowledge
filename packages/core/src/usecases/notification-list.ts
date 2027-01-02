import { plainQuote } from '../domain/comment.js';
import type { AuthorType, NoteOwner, NoteSummary, Viewer } from '../domain/note.js';
import type { SuggestionOutcome } from '../domain/suggestion.js';
import type {
  Clock,
  CommentHead,
  CommentRepository,
  FeedRepository,
  FollowRepository,
  Follows,
  NoteRepository,
  NotificationCursor,
  NotificationEntry,
  NotificationReadTarget,
  NotificationRepository,
  SiteSettingsRepository,
  SuggestionRepository,
  UserRepository,
} from '../ports/index.js';
import { siteSettings } from './admin.js';
import { advanceFollowNews, type FollowNews, findFollowNews } from './follow-news.js';
import { mutedNotesOf } from './follows.js';
import { findInvitedDraft, isOwnDeed } from './notifications.js';
import { findPeople } from './people.js';
import { withSharedNames } from './tag-names.js';

/** 画面の通知の一覧が使う接続口。ノートとコメントは、それぞれのモジュールの公開している口で読む */
export interface NotificationListDeps {
  notifications: NotificationRepository;
  notes: NoteRepository;
  comments: CommentRepository;
  suggestions: Pick<SuggestionRepository, 'findStatuses'>;
  users: Pick<UserRepository, 'findById'>;
  follows: FollowRepository;
  feed: FeedRepository;
  siteSettings: SiteSettingsRepository;
  clock: Clock;
}

/** 一覧に出す通知。題・名前・抜粋は読むときのもの */
export type NotificationItem = {
  id: string;
  at: Date;
  read: boolean;
  /** 開くノート。link ならリンク元のノート、mention なら呼ばれたノート、ほかは反応の付いたノート */
  note: { id: string; title: string };
} /** actor は、読める人か共同編集者に選んだノートの持ち主か、修正提案を送った人 */ & (
  | { kind: 'shared' | 'invited' | 'suggested'; actor: NoteOwner }
  /** だれが決めたかは、送った人に見せない */
  | { kind: 'suggestion_decided'; outcome: Exclude<SuggestionOutcome, 'withdrawn'> }
  | {
      kind: 'comment' | 'reply';
      commentId: string;
      actor: NoteOwner;
      actorType: AuthorType;
      /** コメントの先頭。改行は空白にする */
      excerpt: string;
      /** コメントを書いた人がノートの本文から選んだ文の先頭。改行は空白にする。選んでいなければ null */
      quoteExcerpt: string | null;
    }
  | {
      kind: 'mention';
      actor: NoteOwner;
      actorType: AuthorType;
      /** コメントの先頭か、ノートの本文の呼んだ所の一文（なければ空）。改行は空白にする。そのあとメンションを外していれば空 */
      excerpt: string;
      /** コメントを書いた人がノートの本文から選んだ文の先頭（comment と同じ）。ノートの本文で呼ばれたか、メンションを外していれば null */
      quoteExcerpt: string | null;
      /** コメントで呼ばれたか。ノートの本文で呼ばれたなら false */
      onComment: boolean;
      commentId: string | null;
    }
  /** だれが押したかは見せないので、数だけを持つ */
  | {
      kind: 'like';
      count: number;
      /** 受け取る人のコメントに付いたか。ノートに付いたなら false */
      onComment: boolean;
      commentId: string | null;
      /** いいねの付いたコメントの先頭。改行は空白にする。ノートに付いたなら空 */
      excerpt: string;
    }
  /** links はリンクされた、受け取る人のノート（1 つ以上） */
  | {
      kind: 'link';
      actor: NoteOwner;
      actorType: AuthorType;
      links: { id: string; title: string }[];
    }
);

/** 一覧に出すコメントと一文の長さの上限（文字） */
const EXCERPT_LENGTH = 120;

/**
 * 抜粋を作るために読む、コメントの先頭の長さ（文字）。本文の長さに上限はないので、全部を読むと、長いコメントの通知が
 * 並んだだけで、ベルの数を数えるたびに何百 MB も読む。続く空白は 1 つに縮めるので、EXCERPT_LENGTH より長く読む
 */
const COMMENT_HEAD_LENGTH = 2000;

/** ベルの数を数える上限（行）。これより多くても、この数までにする */
export const UNSEEN_COUNT_MAX = 100;

/** continues は、body のあとにも続きがあるか */
function excerptOf(body: string, continues = false): string {
  const chars = [...body.replace(/\s+/g, ' ').trim()];
  return continues || chars.length > EXCERPT_LENGTH
    ? `${chars.slice(0, EXCERPT_LENGTH).join('')}…`
    : chars.join('');
}

/** 1 文字多く読んだ（COMMENT_HEAD_LENGTH + 1）コメントの抜粋。多く読めた 1 文字は、続きがあるかを決めるのにだけ使う */
function commentExcerpt({ body }: CommentHead): string {
  const chars = [...body];
  return excerptOf(
    chars.slice(0, COMMENT_HEAD_LENGTH).join(''),
    chars.length > COMMENT_HEAD_LENGTH,
  );
}

const linkTo = ({ id, title }: Pick<NoteSummary, 'id' | 'title'>) => ({ id, title });

/**
 * 一覧の行を、いまの状態で見せる形にする。受け取る人がいま読めないノート（非公開にされた、ゴミ箱にある）の通知と、
 * 消されたコメントの通知と、もう決めたか取り下げた修正提案が届いた通知と、もう持ち主でない人への修正提案の通知と、自分のしたことの記録（isOwnDeed）は除く。管理者でも、ほかの人の非公開ノートのことは見せない（findSummaries は一覧と同じ判定）
 */
async function present(
  deps: Pick<NotificationListDeps, 'notes' | 'comments' | 'suggestions' | 'users'>,
  recipientId: string,
  rows: NotificationEntry[],
): Promise<NotificationItem[]> {
  const entries = rows.filter((e) => !isOwnDeed({ ...e, recipientId }));
  if (entries.length === 0) return [];
  const mentioning = new Set(
    entries.flatMap((e) => (e.kind === 'mention' && e.commentId === null ? [e.noteId] : [])),
  );
  // いいねと修正提案の結果は、だれがしたかを見せないので読まない
  const actorIds = new Set(
    entries.flatMap((e) =>
      e.kind === 'like' || e.kind === 'suggestion_decided' ? [] : [e.actorId],
    ),
  );
  const invitedIds = new Set(entries.flatMap((e) => (e.kind === 'invited' ? [e.noteId] : [])));
  const [summaries, comments, sentences, actorsById, invited, suggestions] = await Promise.all([
    deps.notes.findSummaries(
      [...new Set(entries.flatMap((e) => [e.noteId, ...(e.linkedNoteIds ?? [])]))],
      recipientId,
    ),
    deps.comments.findHeads(
      entries.flatMap((e) => e.commentId ?? []),
      COMMENT_HEAD_LENGTH + 1,
    ),
    Promise.all(
      [...mentioning].map(async (noteId) => {
        const mentions = await deps.notes.listMentions(noteId);
        return [noteId, mentions.find((m) => m.userId === recipientId)?.sentence ?? ''] as const;
      }),
    ),
    findPeople(deps.users, actorIds),
    Promise.all(
      [...invitedIds].map(
        async (noteId) => [noteId, await findInvitedDraft(deps, noteId, recipientId)] as const,
      ),
    ),
    deps.suggestions.findStatuses(entries.flatMap((e) => e.suggestionId ?? [])),
  ]);
  const sentenceByNote = new Map(sentences);
  const invitedById = new Map(invited);
  const statusById = new Map(suggestions.map(({ id, status }) => [id, status] as const));
  const notesById = new Map(summaries.map((s) => [s.id, s] as const));
  const commentsById = new Map(comments.map((c) => [c.id, c] as const));
  return entries.flatMap((e): NotificationItem[] => {
    if (e.kind === 'invited') {
      const draft = invitedById.get(e.noteId);
      const actor = actorsById.get(e.actorId);
      if (!draft || actor === undefined) return [];
      const shown = { id: e.id, at: e.createdAt, read: e.read, note: linkTo(draft) };
      return [{ ...shown, kind: 'invited', actor }];
    }
    const note = notesById.get(e.noteId);
    if (note === undefined) return [];
    const common = { id: e.id, at: e.createdAt, read: e.read, note: linkTo(note) };
    if (e.kind === 'suggestion_decided') {
      const status = statusById.get(e.suggestionId ?? '');
      if (status === undefined || status === 'open' || status === 'withdrawn') return [];
      return [{ ...common, kind: 'suggestion_decided', outcome: status }];
    }
    const comment = e.commentId === null ? undefined : commentsById.get(e.commentId);
    if (e.commentId !== null && (comment === undefined || comment.deletedAt !== null)) return [];
    if (e.kind === 'like') {
      const excerpt = comment === undefined ? '' : commentExcerpt(comment);
      const onComment = comment !== undefined;
      return [
        { ...common, kind: 'like', count: e.count, commentId: e.commentId, onComment, excerpt },
      ];
    }
    const actor = actorsById.get(e.actorId);
    if (actor === undefined) return [];
    if (e.kind === 'shared') return [{ ...common, kind: 'shared', actor }];
    if (e.kind === 'suggested') {
      if (statusById.get(e.suggestionId ?? '') !== 'open' || note.owner.id !== recipientId) {
        return [];
      }
      return [{ ...common, kind: 'suggested', actor }];
    }
    if (e.kind === 'link') {
      const links = (e.linkedNoteIds ?? []).flatMap((id) => notesById.get(id) ?? []).map(linkTo);
      if (links.length === 0) return [];
      const { lastEditedByType: actorType } = note;
      return [{ ...common, kind: 'link', actor, actorType, links }];
    }
    if (e.kind === 'mention' && comment === undefined) {
      const { lastEditedByType: actorType } = note;
      const excerpt = excerptOf(sentenceByNote.get(e.noteId) ?? '');
      return [
        {
          ...common,
          kind: 'mention',
          actor,
          actorType,
          excerpt,
          quoteExcerpt: null,
          commentId: null,
          onComment: false,
        },
      ];
    }
    if (comment === undefined) return [];
    const { authorType: actorType, quote, mentionedUserIds } = comment;
    const excerpts = {
      excerpt: commentExcerpt(comment),
      quoteExcerpt: quote && excerptOf(plainQuote(quote)),
    };
    if (e.kind === 'mention') {
      const mentioned = mentionedUserIds.includes(recipientId)
        ? excerpts
        : { excerpt: '', quoteExcerpt: null };
      return [
        {
          ...common,
          kind: 'mention',
          actor,
          actorType,
          ...mentioned,
          commentId: comment.id,
          onComment: true,
        },
      ];
    }
    return [{ ...common, kind: e.kind, commentId: comment.id, actor, actorType, ...excerpts }];
  });
}

/**
 * いま見せられる通知を、after より後ろから新しい順に limit 件まで集める。見せられない通知を除いて足りなければ、続きがなくなるまで読み足す
 * （新しい側が見せられない通知で埋まっても、その前の通知を隠さない）。見せられない通知が多くても読む回数が増えすぎないよう、読む数を倍にしていく
 */
async function presentable(
  deps: Pick<
    NotificationListDeps,
    'notifications' | 'notes' | 'comments' | 'suggestions' | 'users' | 'siteSettings'
  >,
  recipientId: string,
  { after, limit, ...query }: Omit<Parameters<NotificationRepository['list']>[1], 'timeZone'>,
): Promise<NotificationItem[]> {
  const { timeZone } = await siteSettings(deps);
  const items: NotificationItem[] = [];
  let from = after;
  let size = limit;
  while (items.length < limit) {
    const page = await deps.notifications.list(recipientId, {
      ...query,
      timeZone,
      after: from,
      limit: size,
    });
    items.push(...(await present(deps, recipientId, page.items)));
    if (page.next === null) break;
    from = page.next;
    size *= 2;
  }
  return items.slice(0, limit);
}

/**
 * 自分への通知（GET /notifications）。いま見せられる通知を新しい順に limit 件返す。見せられない通知と、ミュートしている（ほかの人の）ノートの通知は、
 * ページに数える前に除く。通知そのものは作って残すので、読めるように戻すかミュートをやめればまた並ぶ
 */
export async function listNotifications(
  deps: Omit<NotificationListDeps, 'clock'>,
  viewer: Viewer,
  {
    after,
    limit,
    unread,
    comments,
  }: { after?: NotificationCursor; limit: number; unread?: boolean; comments?: boolean },
): Promise<{
  items: NotificationItem[];
  /** フォロー中の新着のまとめ。先頭のページだけで、続きのページと、新着がないときは null */
  followed: FollowNews | null;
  next: NotificationCursor | null;
}> {
  const follows = await deps.follows.list(viewer.userId);
  const mutedNoteIds = await mutedNotesOf(deps, viewer, follows);
  const [found, followed] = await Promise.all([
    // 続きがあるかを知るために 1 件多く集める
    presentable(deps, viewer.userId, {
      after,
      limit: limit + 1,
      unread,
      comments,
      mutedNoteIds,
    }),
    !comments && after === undefined ? shownFollowNews(deps, viewer, follows) : null,
  ]);
  const items = found.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    followed,
    next: found.length > limit && last ? { at: last.at, id: last.id } : null,
  };
}

/** 一覧に見せるフォロー中の新着。タグは、ほかの画面と同じ表記にする */
async function shownFollowNews(
  deps: Omit<NotificationListDeps, 'clock'>,
  viewer: Viewer,
  follows: Follows,
): Promise<FollowNews | null> {
  const news = await findFollowNews(deps, viewer, follows);
  return news && { ...news, tags: await withSharedNames(deps, viewer, news.tags) };
}

/** ベルに重ねるもの */
export interface Unseen {
  /** まだ見ていない、自分宛ての通知の数 */
  unseen: number;
  unread: number;
  /** まだ見ていないフォロー中の新着があるか。自分宛てではないので数には足さない */
  followed: boolean;
}

/** ベルに重ねるもの（GET /notifications/count）。通知は一覧での行の数で、一覧に出ないものは数えず、UNSEEN_COUNT_MAX で止める */
export async function countUnseenNotifications(
  deps: Omit<NotificationListDeps, 'clock'>,
  viewer: Viewer,
): Promise<Unseen> {
  const follows = await deps.follows.list(viewer.userId);
  const mutedNoteIds = await mutedNotesOf(deps, viewer, follows);
  const query = { limit: UNSEEN_COUNT_MAX, mutedNoteIds };
  const [unseen, unread, news] = await Promise.all([
    presentable(deps, viewer.userId, { ...query, unseen: true }),
    presentable(deps, viewer.userId, { ...query, unread: true }),
    findFollowNews(deps, viewer, follows),
  ]);
  return { unseen: unseen.length, unread: unread.length, followed: news !== null && !news.seen };
}

/** 画面に出したところ。throughId は先頭の通知の ID、followedSeq はフォロー中の新着のまとめ（FollowNews）の seq。出していなければ省く */
export interface ShownNotifications {
  throughId?: string;
  followedSeq?: number;
}

/** 一覧を見た（POST /notifications/seen）。画面に出したところを受け取り、そのあとに届いたものは見たことにしない */
export async function seeNotifications(
  deps: NotificationListDeps,
  viewer: Viewer,
  { throughId, followedSeq }: ShownNotifications,
): Promise<Unseen> {
  await Promise.all([
    throughId !== undefined &&
      deps.notifications.markSeen(viewer.userId, throughId, deps.clock.now()),
    followedSeq !== undefined && advanceFollowNews(deps, viewer, 'seen', followedSeq),
  ]);
  return countUnseenNotifications(deps, viewer);
}

/** 既読にする（POST /notifications/read）。notificationId は指定の行だけ、noteId はそのノートの通知だけ、commentIds はそのコメントの通知だけ、ほかは画面に出したところまで */
export async function readNotifications(
  deps: NotificationListDeps,
  viewer: Viewer,
  target:
    | { notificationId: string }
    | Exclude<NotificationReadTarget, { notificationId: string } | { throughId: string }>
    | ShownNotifications,
): Promise<Unseen> {
  const read = (t: NotificationReadTarget) =>
    deps.notifications.markRead(viewer.userId, t, deps.clock.now());
  if ('notificationId' in target) {
    await read({ ...target, timeZone: (await siteSettings(deps)).timeZone });
  } else if ('noteId' in target || 'commentIds' in target) {
    await read(target);
  } else {
    const { throughId, followedSeq } = target;
    await Promise.all([
      throughId !== undefined && read({ throughId }),
      followedSeq !== undefined && advanceFollowNews(deps, viewer, 'read', followedSeq),
    ]);
  }
  return countUnseenNotifications(deps, viewer);
}
