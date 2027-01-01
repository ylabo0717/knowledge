import { plainQuote } from '../domain/comment.js';
import { mailLocale } from '../domain/locale.js';
import {
  accessOf,
  canRead,
  canReadDraft,
  type DraftHead,
  isPublic,
  type Note,
} from '../domain/note.js';
import {
  commentTargets,
  type MailedKind,
  type NamedKind,
  type NotificationMailContent,
  type NotificationTarget,
  notificationKey,
  notificationMail,
  receivesMail,
  suggestionKey,
  wantsPublished,
} from '../domain/notification.js';
import { tagKey } from '../domain/tag.js';
import type {
  Clock,
  CommentRepository,
  FollowRepository,
  IdGenerator,
  Mailer,
  NoteRepository,
  NotificationRepository,
  PendingNotification,
  SuggestionRepository,
  User,
  UserRepository,
} from '../ports/index.js';
import { type MailTemplatesDeps, mailTemplates } from './current-mail-templates.js';
import { isMuted, mutedOf } from './follows.js';
import { MAIL_RUN_LIMIT_MS } from './mail-run.js';
import { getPublicNote } from './notes.js';
import type { Stoppable } from './stoppable.js';

/** 通知を作る操作が使う接続口。ノート・コメント・人は、それぞれのモジュールの公開している口で読む */
export interface NotifyDeps {
  notifications: NotificationRepository;
  notes: NoteRepository;
  comments: CommentRepository;
  users: Pick<UserRepository, 'findById'>;
  ids: IdGenerator;
  clock: Clock;
}

async function addNotifications(deps: NotifyDeps, targets: NotificationTarget[]): Promise<void> {
  const at = deps.clock.now();
  await deps.notifications.add(
    targets.map((target) => {
      const notification = { ...target, id: deps.ids.newId() };
      return { ...notification, key: notificationKey(notification), at };
    }),
  );
}

const addNotification = (deps: NotifyDeps, target: NotificationTarget) =>
  addNotifications(deps, [target]);

/** 受け取る人がノートを読めるか。管理者でも、ほかの人の非公開ノートのことは知らせないので、管理者の権限は使わない */
const readableBy = (note: Note, recipientId: string) =>
  canRead(accessOf(note), { kind: 'session', userId: recipientId, role: 'member' });

/** コメントで呼んだ人に知らせられるか。そのあとに無効になった人と、ノートを読めない人には知らせない */
async function canTell(
  deps: Pick<NotifyDeps, 'users'>,
  note: Note,
  recipientId: string,
): Promise<boolean> {
  return readableBy(note, recipientId) && (await isActive(deps, recipientId));
}

async function isActive(deps: Pick<NotifyDeps, 'users'>, userId: string): Promise<boolean> {
  const user = await deps.users.findById(userId);
  return user !== null && !user.disabled && !user.pending;
}

/** 公開中の版を書いた人の ID。共同編集者が書いた版のメンションとリンクを、持ち主からの知らせにしない。版がなければ持ち主 */
async function writerOf(deps: Pick<NotifyDeps, 'notes'>, note: Note): Promise<string> {
  const revision = await deps.notes.findRevision(note.id, note.revision, 'all');
  return revision?.author.id ?? note.owner.id;
}

/** コメントのいまの状態で知らせる相手。消したコメントと、見つからないノートのコメントでは空 */
async function targetsOfComment(
  deps: NotifyDeps,
  commentId: string,
): Promise<NotificationTarget[]> {
  const comment = await deps.comments.findById(commentId);
  if (comment === null || comment.deletedAt !== null) return [];
  const note = await deps.notes.findById(comment.noteId);
  if (note === null) return [];
  const parent = comment.parentId === null ? null : await deps.comments.findById(comment.parentId);
  const targets: NotificationTarget[] = [];
  for (const target of commentTargets(comment, note.owner.id, parent?.author.id ?? null)) {
    if (target.kind === 'mention' && !(await canTell(deps, note, target.recipientId))) {
      continue;
    }
    targets.push(target);
  }
  return targets;
}

/**
 * コメントを書いたイベント（comment.posted）を受けて、ノートの持ち主・返信先のコメントを書いた人・本文で呼んだ人への通知を作る。
 * 何度受け取っても、同じ相手への通知は 1 つ
 */
export async function notifyComment(deps: NotifyDeps, commentId: string): Promise<void> {
  await addNotifications(deps, await targetsOfComment(deps, commentId));
}

/**
 * コメントを編集したイベント（comment.edited）を受けて、本文で呼んだ人のうち、まだ知らせていない人への通知を作る。
 * ノートの持ち主と返信先を書いた人には、書いたときに知らせてあるので、編集では知らせない
 */
export async function notifyEditedComment(deps: NotifyDeps, commentId: string): Promise<void> {
  const targets = await targetsOfComment(deps, commentId);
  await addNotifications(
    deps,
    targets.filter((target) => target.kind === 'mention'),
  );
}

/**
 * いいねを付けたイベント（note.liked）を受けて、ノートの持ち主への通知を作る。
 * 同じ人の同じノートへのいいねは、付け直しても 1 回だけ知らせる
 */
export async function notifyLike(deps: NotifyDeps, noteId: string, userId: string): Promise<void> {
  const note = await deps.notes.findById(noteId);
  if (note === null || note.owner.id === userId) return;
  await addNotification(deps, {
    recipientId: note.owner.id,
    kind: 'like',
    noteId,
    actorId: userId,
    commentId: null,
    linkedNoteIds: null,
    suggestionId: null,
  });
}

/**
 * コメントにいいねを付けたイベント（comment.liked）を受けて、コメントを書いた人への通知を作る。
 * 知らせる回数は notifyLike と同じ。消したコメントは知らせない
 */
export async function notifyCommentLike(
  deps: NotifyDeps,
  commentId: string,
  userId: string,
): Promise<void> {
  const comment = await deps.comments.findById(commentId);
  if (comment === null || comment.deletedAt !== null || comment.author.id === userId) return;
  await addNotification(deps, {
    recipientId: comment.author.id,
    kind: 'like',
    noteId: comment.noteId,
    actorId: userId,
    commentId,
    linkedNoteIds: null,
    suggestionId: null,
  });
}

/**
 * 修正提案が足されたか閉じたイベント（suggestion.changed）を受けて、読者の提案が届いたことはノートの持ち主に、決まったことは送った人に知らせる。
 * イベントの中身ではなく、いまの状態を見る。配る前に決まった提案は、届いたことを知らせない。
 * 閉じた提案が届いた通知は、もう一覧に出ないので既読にし、ベルの数を数えるたびに読み直さない。
 * 書き手の AI の提案は、書き手が頼んだものなので知らせない
 */
export async function notifySuggestion(
  deps: NotifyDeps & { suggestions: Pick<SuggestionRepository, 'find'> },
  noteId: string,
  suggestionId: string,
): Promise<void> {
  const suggestion = await deps.suggestions.find(noteId, suggestionId);
  if (suggestion?.origin.kind !== 'reader') return;
  const about = { noteId, commentId: null, linkedNoteIds: null, suggestionId: suggestion.id };
  const readerId = suggestion.origin.userId;
  if (suggestion.closedBy === null) {
    const draft = await deps.notes.findDraftHead(noteId);
    if (draft === null) return;
    await addNotification(deps, {
      ...about,
      kind: 'suggested',
      recipientId: draft.ownerId,
      actorId: readerId,
    });
    return;
  }
  await deps.notifications.markKeyRead(suggestionKey('suggested', suggestion.id), deps.clock.now());
  if (suggestion.status === 'withdrawn') return;
  await addNotification(deps, {
    ...about,
    kind: 'suggestion_decided',
    recipientId: readerId,
    actorId: suggestion.closedBy,
  });
}

/**
 * ノートを公開したか公開範囲を変えたイベントを受けて、そのノートからリンクしているほかの人のノートの、持ち主への通知を作る。
 * 持ち主ごとに 1 つにまとめる。イベントの中身ではなくいまの公開中の版のリンクを見て、まだ知らせていないリンク先だけを知らせるので、
 * 何度受け取っても、公開し直しても、同じリンクは 1 回だけになる
 * （配信は同時に 1 つしか動かない）。送らずにやめた通知のリンク先は、知らせたことにしない。
 * 持ち主が無効なノートと、リンク元の持ち主が読めないノートへのリンクは知らせない。公開した共同編集者のノートへのリンクは、
 * 作っても見せず（isOwnDeed）、ほかの人が同じ本文を公開し直したときに、その人からの知らせにしないための記録にする
 */
export async function notifyLinks(deps: NotifyDeps, noteId: string): Promise<void> {
  const note = await deps.notes.findById(noteId);
  if (note === null) return;
  const links = (await deps.notes.listOutgoingLinks(noteId, note.owner.id)).filter(
    ({ note: { owner } }) =>
      owner.id !== note.owner.id && !owner.disabled && readableBy(note, owner.id),
  );
  if (links.length === 0) return;
  const actorId = await writerOf(deps, note);
  const notified = new Set(await deps.notifications.listNotifiedLinks(noteId));
  const byOwner = new Map<string, string[]>();
  for (const { note: target } of links) {
    if (notified.has(target.id)) continue;
    byOwner.set(target.owner.id, [...(byOwner.get(target.owner.id) ?? []), target.id]);
  }
  await addNotifications(
    deps,
    [...byOwner].map(([recipientId, linkedNoteIds]) => ({
      recipientId,
      kind: 'link',
      noteId,
      actorId,
      commentId: null,
      linkedNoteIds,
      suggestionId: null,
    })),
  );
}

/**
 * ノートを公開したか公開範囲を変えたイベントを受けて、本文で呼んだ人（@ユーザー名）への通知を作る。
 * notifyLinks と同じく、いまの公開中の版を見る。書いた本人への通知は、見せない記録にする
 */
export async function notifyMentions(deps: NotifyDeps, noteId: string): Promise<void> {
  const note = await deps.notes.findById(noteId);
  if (note === null) return;
  const mentioned = await deps.notes.listMentions(noteId);
  if (mentioned.length === 0) return;
  const actorId = await writerOf(deps, note);
  await notifyNamed(
    deps,
    { kind: 'mention', noteId, actorId },
    ['mention'],
    mentioned.map((m) => m.userId).filter((userId) => readableBy(note, userId)),
  );
}

/**
 * ノートを公開したか公開範囲・読める人を変えたイベントを受けて、読める人に指定した人への通知を作る。
 * 共同編集者には、選んだことを知らせてあるので重ねて知らせない。同じノートの本文で呼んだことを知らせた人にも、
 * そちらでノートを開けるので重ねて知らせない（notifyMentions のあとに呼ぶ）
 */
export async function notifyReaders(deps: NotifyDeps, noteId: string): Promise<void> {
  const note = await deps.notes.findById(noteId);
  if (note === null) return;
  await notifyNamed(
    deps,
    { kind: 'shared', noteId, actorId: note.owner.id },
    ['mention', 'shared'],
    note.readerIds.filter((id) => readableBy(note, id) && !note.coEditorIds.includes(id)),
  );
}

/**
 * ノートを公開したか共同編集者を変えたイベントを受けて、共同編集者に選ばれた人への通知を作る。
 * 選ばれた人は公開する前の下書きも書けるので、まだ公開していないノートでも知らせる
 */
export async function notifyCoEditors(deps: NotifyDeps, noteId: string): Promise<void> {
  const draft = await deps.notes.findDraftHead(noteId);
  if (draft === null || draft.deletedAt !== null) return;
  await notifyNamed(
    deps,
    { kind: 'invited', noteId, actorId: draft.ownerId },
    ['invited'],
    draft.coEditors.map((person) => person.id),
  );
}

/**
 * ノートに名前を挙げられた人（recipientIds）のうち、toldBy のどれかでまだ知らせておらず、無効でない人に通知を作る。
 * 外してから挙げ直しても、公開し直しても、同じノートからは 1 人 1 回だけになる。送らずにやめた通知は、知らせたことにしない
 */
async function notifyNamed(
  deps: NotifyDeps,
  notification: Pick<NotificationTarget, 'noteId' | 'actorId'> & { kind: NamedKind },
  toldBy: NamedKind[],
  recipientIds: string[],
): Promise<void> {
  if (recipientIds.length === 0) return;
  const notified = await deps.notifications.listNotified(notification.noteId, toldBy, recipientIds);
  // 自分のしたことの記録（isOwnDeed）は本人に見せていないので、同じ種類を知らせ直さないためだけに数える
  const told = new Set(
    notified.filter((n) => n.kind === notification.kind || !isOwnDeed(n)).map((n) => n.recipientId),
  );
  for (const recipientId of recipientIds) {
    if (told.has(recipientId) || !(await isActive(deps, recipientId))) continue;
    await addNotification(deps, {
      ...notification,
      recipientId,
      commentId: null,
      linkedNoteIds: null,
      suggestionId: null,
    });
  }
}

/** ノートを公開したか、公開範囲・読める人・共同編集者を変えたか、ゴミ箱に出し入れしたイベントを受けて、ノートから生まれる通知をすべて作る */
export async function notifyFromNote(deps: NotifyDeps, noteId: string): Promise<void> {
  await notifyLinks(deps, noteId);
  await notifyMentions(deps, noteId);
  await notifyCoEditors(deps, noteId);
  await notifyReaders(deps, noteId);
}

/** 初めて公開した知らせを作る操作が使う接続口 */
export interface NotifyFirstSharedDeps extends NotifyDeps {
  users: Pick<UserRepository, 'findById' | 'listActiveMailChoices'>;
  follows: Pick<FollowRepository, 'findAudience'>;
}

/**
 * ノートを初めてほかの人に見せたイベント（note.first_shared）を受けて、有効な人のうち、新しいノートのメールを受け取る人への通知を作る。
 * 持ち主と公開中の版を書いた人、書いた人かタグをミュートしている人には知らせない。同じノートのメンションかリンクをメールで知らせる
 * 人にも、重ねて知らせない。一緒に記録した公開のイベントが先に配られるので、その通知はもうできている
 * （公開のイベントの配信が失敗して後回しになったときだけは、2 通になる）。
 * もう公開ノートでなければ何もしない。何度受け取っても、同じノートは 1 人 1 回だけになる
 */
export async function notifyFirstShared(
  deps: NotifyFirstSharedDeps,
  noteId: string,
): Promise<void> {
  const note = await getPublicNote(deps, noteId);
  if (note === null) return;
  const ownerId = note.owner.id;
  const [people, audience, writerId] = await Promise.all([
    deps.users.listActiveMailChoices(),
    deps.follows.findAudience({ ownerId, tags: note.tags.map(tagKey) }),
    writerOf(deps, note),
  ]);
  const followers = new Set(audience.followerIds);
  const muters = new Set(audience.muterIds);
  const wanting = people.filter(
    ({ id, notificationMails: { published } }) =>
      id !== ownerId &&
      id !== writerId &&
      wantsPublished(published, { follows: followers.has(id), mutes: muters.has(id) }),
  );
  const notified = await deps.notifications.listNotified(
    noteId,
    ['mention', 'link'],
    wanting.map((person) => person.id),
  );
  await addNotifications(
    deps,
    wanting
      .filter(
        ({ id, notificationMails }) =>
          !notified.some(
            (n) => n.recipientId === id && !isOwnDeed(n) && receivesMail(notificationMails, n.kind),
          ),
      )
      .map(({ id }) => ({
        recipientId: id,
        kind: 'published',
        noteId,
        actorId: ownerId,
        commentId: null,
        linkedNoteIds: null,
        suggestionId: null,
      })),
  );
}

/** 受け取る人がいまも書けるノートの下書き。共同編集者に選ばれた知らせは、まだ公開していないこともあるので下書きを見せる。もう書けないか、ゴミ箱にあれば null */
export async function findInvitedDraft(
  deps: { notes: Pick<NoteRepository, 'findDraftHead'> },
  noteId: string,
  recipientId: string,
): Promise<DraftHead | null> {
  const draft = await deps.notes.findDraftHead(noteId);
  const viewer = { kind: 'session', userId: recipientId, role: 'member' } as const;
  return draft !== null && canReadDraft(draft, viewer) ? draft : null;
}

/** 自分のしたことの通知か。もう知らせたことにするための記録で、一覧にもメールにも出さない */
export const isOwnDeed = (n: Pick<NotificationTarget, 'recipientId' | 'actorId'>) =>
  n.recipientId === n.actorId;

/** 通知を送る操作が使う接続口 */
export interface SendNotificationDeps extends MailTemplatesDeps {
  notifications: NotificationRepository;
  notes: NoteRepository;
  comments: CommentRepository;
  users: UserRepository;
  follows: Pick<FollowRepository, 'mutesNote' | 'list'>;
  mailer: Mailer;
  clock: Clock;
  /** メールに書くノートの URL の起点（例: https://knowledge.example.co.jp） */
  webOrigin: string;
}

/** 1 度に読む通知の数 */
const PENDING_BATCH = 100;

/** 1 回に送れなかった通知がこの数になったら、残りを次の回に回す */
const MAX_FAILURES = 100;

/**
 * いいねのメールを、付いてから待つ時間。この間に同じノートかコメントに付いたほかのいいねと、1 通にまとめる。
 * いちばん古いいいねから数えるので、付き続けても、これより長くは待たない。
 * 待つ間に取り消されたいいねも数える。付いたことはベルにも残り、取り消しても消えないので、数をそろえる
 */
export const LIKE_MAIL_WAIT_MS = 30 * 60 * 1000;

/** まだ送っていない通知の ID を、送る順に、残りがなくなるまで 1 つずつ返す。まとめるために待っているいいねは返さない。この回に送れなかった通知は列の最後に残るが、同じものは 2 度返さない */
async function* pendingIds({
  notifications,
  clock,
}: Pick<SendNotificationDeps, 'notifications' | 'clock'>): AsyncGenerator<string> {
  const seen = new Set<string>();
  const likesUntil = new Date(clock.now().getTime() - LIKE_MAIL_WAIT_MS);
  for (;;) {
    const batch = (await notifications.listPending(PENDING_BATCH, likesUntil)).filter(
      ({ id }) => !seen.has(id),
    );
    if (batch.length === 0) return;
    for (const { id } of batch) {
      seen.add(id);
      yield id;
    }
  }
}

/** 作ってからこの時間のうちに送れなかった通知はあきらめる。メールのサーバーが直ったときに古い知らせをまとめて送らない */
export const NOTIFICATION_GIVE_UP_MS = 24 * 60 * 60 * 1000;

const nameOf = (person: Pick<User, 'disabled' | 'displayName'>) =>
  person.disabled ? null : person.displayName;

/**
 * 送る通知のメールに書くことを、いまの状態から集める。知らせる意味がなくなっていれば null。
 * 受け取る人が無効、受け取る人がノートを読めなくなった（非公開にした、ゴミ箱に移した）、コメントを消した、リンクやメンションを外した、
 * のどれかなら知らせない。管理者でも、ほかの人の非公開ノートのことは知らせない
 */
async function mailContent(
  deps: SendNotificationDeps,
  n: PendingNotification & { kind: MailedKind },
  recipient: User,
): Promise<NotificationMailContent | null> {
  if (recipient.disabled) return null;
  const noteUrl = `${deps.webOrigin}/notes/${n.noteId}`;
  const url =
    n.commentId === null ? noteUrl : `${noteUrl}?comment=${encodeURIComponent(n.commentId)}`;
  const settingsUrl = `${deps.webOrigin}/settings#notification-mails`;
  const actor = await deps.users.findById(n.actorId);
  const actorName = actor && nameOf(actor);
  if (n.kind === 'invited') {
    const draft = await findInvitedDraft(deps, n.noteId, recipient.id);
    if (draft === null) return null;
    return { kind: 'invited', noteTitle: draft.title, url, settingsUrl, actorName };
  }
  const note = await deps.notes.findById(n.noteId);
  if (note === null || !readableBy(note, recipient.id)) return null;
  const noteTitle = note.title;
  const comment = n.commentId === null ? null : await deps.comments.findById(n.commentId);
  if (n.commentId !== null && (comment === null || comment.deletedAt !== null)) return null;
  if (n.kind === 'like') {
    return {
      kind: 'like',
      noteTitle,
      settingsUrl,
      url,
      comment: comment?.body ?? null,
      // まとめる数は、送ると決めてから数える
      count: 1,
    };
  }
  if (n.kind === 'shared') {
    // 全員に公開し直したあとに「指定しました」と知らせない
    if (!note.readerIds.includes(recipient.id)) return null;
    return {
      kind: 'shared',
      noteTitle,
      url,
      settingsUrl,
      actorName,
    };
  }
  if (n.kind === 'published') {
    // 指定した人だけに変えたノートは、読める人に指定した知らせで伝える
    if (!isPublic(accessOf(note))) return null;
    const [preview] = await deps.notes.findLinkPreviews([note.id], recipient.id);
    return {
      kind: 'published',
      noteTitle,
      url,
      settingsUrl,
      actorName,
      actorType: note.lastEditedByType,
      passage: null,
      quote: preview?.excerpt ?? '',
    };
  }
  if (n.kind === 'link') {
    const links = (await deps.notes.listOutgoingLinks(note.id, recipient.id)).filter(
      ({ note: target }) =>
        target.owner.id === recipient.id && n.linkedNoteIds?.includes(target.id),
    );
    if (links.length === 0) return null;
    return {
      kind: 'link',
      noteTitle,
      url,
      settingsUrl,
      actorName,
      actorType: note.lastEditedByType,
      links: links.map(({ note: target, context }) => ({
        title: target.title,
        sentence: context?.sentence ?? '',
      })),
    };
  }
  if (n.kind === 'mention' && comment === null) {
    const mention = (await deps.notes.listMentions(note.id)).find((m) => m.userId === recipient.id);
    if (mention === undefined) return null;
    return {
      kind: 'mention',
      noteTitle,
      url,
      settingsUrl,
      actorName,
      actorType: note.lastEditedByType,
      passage: null,
      quote: mention.sentence,
    };
  }
  if (comment === null) return null;
  if (n.kind === 'mention' && !comment.mentionedUserIds.includes(recipient.id)) return null;
  return {
    kind: n.kind,
    noteTitle,
    url,
    settingsUrl,
    actorName: nameOf(comment.author),
    actorType: comment.authorType,
    passage: comment.quote && plainQuote(comment.quote),
    quote: comment.body,
  };
}

/** 新しいノートのメールを、いまの設定とフォロー・ミュートでも受け取るか。列で待つ間に変えた人へ送らないよう、送る直前にも確かめる */
async function stillWantsPublished(
  deps: SendNotificationDeps,
  noteId: string,
  recipient: User,
): Promise<boolean> {
  const [note, follows] = await Promise.all([
    deps.notes.findById(noteId),
    deps.follows.list(recipient.id),
  ]);
  if (note === null) return false;
  const tags = new Set(note.tags.map(tagKey));
  return wantsPublished(recipient.notificationMails.published, {
    follows:
      follows.authors.some(({ author }) => author.id === note.owner.id) ||
      follows.tags.some(({ key }) => tags.has(key)),
    mutes: isMuted(note, { userId: recipient.id }, mutedOf(follows)),
  });
}

/** 送り終えた初めて公開した知らせを残しておく日数 */
const KEEP_PUBLISHED_DAYS = 30;

/**
 * 送り終えて KEEP_PUBLISHED_DAYS 日たった、初めて公開した知らせを消し、消した数を返す（ジョブ処理が毎時呼ぶ）。
 * 公開 1 件ごとに有効な人の数だけできるので、残すと際限なく増える。画面には出さず、もう知らせたかを調べるのにも使わないので、消しても見え方は変わらない
 */
export function purgePublishedNotifications({
  notifications,
  clock,
}: {
  notifications: Pick<NotificationRepository, 'deletePublished'>;
  clock: Clock;
}): Promise<number> {
  return notifications.deletePublished(
    new Date(clock.now().getTime() - KEEP_PUBLISHED_DAYS * 24 * 60 * 60 * 1000),
  );
}

export interface SendNotificationsResult {
  sent: number;
  /** 送らないことにしたもの。知らせる意味がなくなった、受け取る人がメールを止めているかミュートしている、もう画面で読んだ */
  dropped: number;
  /** 送れないまま NOTIFICATION_GIVE_UP_MS を過ぎ、あきらめたもの */
  expired: number;
  /** 送れなかったもの。次の回に送り直す */
  failed: { id: string; error: unknown }[];
}

/**
 * まだ送っていない通知をメールで送る（ジョブ処理が 1 分ごとに呼ぶ）。残りがなくなるか、MAIL_RUN_LIMIT_MS がたつか、MAX_FAILURES 件を送れないまで続ける。
 * 送った件数では区切らないのは、公開 1 件の知らせが有効な人の数だけできるため。区切ると、公開が続いたときに、送らないと決めるだけの行でも列が進まず、
 * あとの知らせが何時間も遅れて時間切れになる。
 * いいねは LIKE_MAIL_WAIT_MS 待ち、同じノートかコメントに付いたものを 1 通にまとめる。
 * 前のメールを待つ間に送り終えたか読まれたものを送らないよう、1 件ずついまの状態を取り直してから送る。
 * 送れなかった通知は後ろへ回して次の回から送り直し、作ってから NOTIFICATION_GIVE_UP_MS を過ぎたらあきらめる。
 * 送ってから送り終えたことを記録する前に止まったら、次の回にもう一度送る（同じメールが 2 通届くことがある）
 */
export async function sendNotifications(
  deps: SendNotificationDeps & Stoppable,
): Promise<SendNotificationsResult> {
  const result: SendNotificationsResult = { sent: 0, dropped: 0, expired: 0, failed: [] };
  const startedAt = deps.clock.now().getTime();
  // メールの設定がなかった間などにたまった時間切れは、1 件ずつ読まずに先にまとめて片付け、新しい通知を待たせない。
  // メールはあきらめても画面の一覧には出ているので、知らせる意味がなくなったもの（dropped）とは分ける
  result.expired = await deps.notifications.expirePending(
    new Date(startedAt - NOTIFICATION_GIVE_UP_MS),
    new Date(startedAt),
  );
  let templates: Awaited<ReturnType<typeof mailTemplates>> | undefined;
  /** この回に送ったか送れなかったメールにまとめた通知。同じメールを、まとめた数だけ送り直さない */
  const mailed = new Set<string>();
  for await (const id of pendingIds(deps)) {
    if (mailed.has(id)) continue;
    const now = deps.clock.now();
    if (deps.stopping?.aborted || now.getTime() - startedAt >= MAIL_RUN_LIMIT_MS) break;
    // メールのサーバーが止まっている間に、たまった通知の数だけ失敗とログを重ねない
    if (result.failed.length >= MAX_FAILURES) break;
    const n = await deps.notifications.findPending(id);
    if (n === null) continue;
    const recipient = await deps.users.findById(n.recipientId);
    const content = recipient && (await mailContent(deps, n, recipient));
    if (!content) {
      await deps.notifications.finish([n.id], 'dropped', now);
      result.dropped++;
      continue;
    }
    // 画面の一覧には出しているか、ミュートをやめれば出るので、メールを送らなくても知らせたことに数える（知らせる意味がなくなったもの（dropped）とは分ける）
    const read = n.read || isOwnDeed(n);
    if (
      read ||
      !receivesMail(recipient.notificationMails, n.kind) ||
      (await deps.follows.mutesNote(recipient.id, n.noteId)) ||
      (n.kind === 'published' && !(await stillWantsPublished(deps, n.noteId, recipient)))
    ) {
      await deps.notifications.finish([n.id], read ? 'read' : 'mail_off', now);
      result.dropped++;
      continue;
    }
    const ids = content.kind === 'like' ? await deps.notifications.listPendingLikes(n) : [n.id];
    // 確かめている間に読まれた。次の回に、読んだものとして片付ける
    if (!ids.includes(n.id)) continue;
    for (const merged of ids) mailed.add(merged);
    const counted = content.kind === 'like' ? { ...content, count: ids.length } : content;
    templates ??= await mailTemplates(deps);
    try {
      const mail = notificationMail(counted, mailLocale(recipient), templates);
      await deps.mailer.send({ to: recipient.email, ...mail });
    } catch (error) {
      // まとめたものもすべて後ろへ回す。残すと列の先頭を埋め、ほかの通知まで止める
      await deps.notifications.postpone(ids, deps.clock.now());
      result.failed.push({ id: n.id, error });
      continue;
    }
    await deps.notifications.finish(ids, 'sent', deps.clock.now());
    result.sent++;
  }
  return result;
}
