import type { DomainEvent } from '../domain/event.js';
import type {
  BookmarkRepository,
  Clock,
  CommentRepository,
  DeliveryResult,
  EventOutbox,
  FollowRepository,
  LikeRepository,
  LinkCardRepository,
  NoteViewRepository,
  PeerReviewRepository,
  ReviewRepository,
  SemanticIndex,
  SuggestionRepository,
} from '../ports/index.js';
import { addToFeed, type FeedDeps } from './feed.js';
import { reserveLinkCards } from './link-cards.js';
import {
  type NotifyFirstSharedDeps,
  notifyComment,
  notifyCommentLike,
  notifyEditedComment,
  notifyFirstShared,
  notifyFromNote,
  notifyLike,
  notifySuggestion,
} from './notifications.js';
import { reindexAttachment, reindexNote, type SearchDeps } from './search.js';
import type { Stoppable } from './stoppable.js';

/**
 * イベントを配る操作が使う接続口。受け取る側（検索の索引、意味検索の埋め込みの予約、フィード、いいね、コメント、修正提案、
 * 編集画面から頼んだレビュー、人に頼んだ原稿の確認、ブックマーク、ノートのミュート、閲覧の記録と集計、通知、外のサイトのリンクのカード）が使うものを含む
 */
export interface EventDeps extends SearchDeps, FeedDeps, NotifyFirstSharedDeps {
  outbox: Pick<EventOutbox, 'deliver'>;
  /** 意味検索の索引。配るときは予約するだけで、埋め込みはジョブ（embedPendingNotes）が作る */
  semantic: Pick<SemanticIndex, 'reserve'>;
  likes: LikeRepository;
  bookmarks: BookmarkRepository;
  follows: Pick<FollowRepository, 'removeNote' | 'findAudience'>;
  comments: CommentRepository;
  suggestions: Pick<SuggestionRepository, 'removeAll' | 'find'>;
  reviews: Pick<ReviewRepository, 'removeAll'>;
  peerReviews: Pick<PeerReviewRepository, 'removeAll'>;
  views: NoteViewRepository;
  /** 外のサイトのリンクのカード。配るときは予約するだけで、相手のページはジョブ（readLinkPages）が読む */
  linkCards: Pick<LinkCardRepository, 'replaceNote'>;
  /** この画面の URL の起点 */
  webOrigin: string;
}

/** 1 回の取り出しで配るイベントの数。1 回の配信は 1 つのトランザクションで行うので、長くなりすぎないようにする */
const DELIVERY_BATCH = 100;

/** 閲覧の記録を、ノートのいまの持ち主のものにする。完全に消したノートの記録は、完全削除のイベントで消える */
async function changeViewsOwner(
  deps: Pick<EventDeps, 'notes' | 'views'>,
  noteId: string,
): Promise<void> {
  const note = await deps.notes.findById(noteId);
  if (note !== null) await deps.views.changeOwner(noteId, note.owner.id);
}

/**
 * 公開範囲か、読める人か、共同編集者が変わったか、ゴミ箱に出し入れした。索引はノートのいまの状態から作るので、非公開にしたノートは
 * 持ち主だけに、ゴミ箱のノートは索引から外れる。もうあるフィードの項目は、見せるときにいまの状態で確かめるので、流し直すとき（addToFeed）のほかは変えない。
 * 非公開かゴミ箱のあいだ知らせなかったリンクとメンションは、読めるようになったときに知らせる
 */
async function noteAudienceChanged(deps: Omit<EventDeps, 'outbox'>, noteId: string): Promise<void> {
  await reindexNote(deps, noteId);
  await deps.semantic.reserve(noteId, deps.clock.now());
  await notifyFromNote(deps, noteId);
}

/**
 * イベントを、種類ごとに受け取る側へ渡す。
 * 受け取る側は何度受け取っても同じ結果になるようにする。検索の索引は、イベントの中身ではなくノートのいまの公開中の版と、添付ファイルのいまの読んだ結果から作る。
 * 意味検索の埋め込みは推論を待たないよう、ここではノートを予約するだけにし、ジョブがノートのいまの状態から作る。
 * フィードの項目はイベントの中身から作り、同じ版の項目は 1 件にする
 */
async function handleEvent(deps: Omit<EventDeps, 'outbox'>, event: DomainEvent): Promise<void> {
  switch (event.type) {
    case 'note.published':
      await reindexNote(deps, event.noteId);
      await deps.semantic.reserve(event.noteId, deps.clock.now());
      await addToFeed(deps, event);
      await notifyFromNote(deps, event.noteId);
      await reserveLinkCards(deps, event.noteId, 'note');
      return;
    case 'note.visibility_changed':
      await addToFeed(deps, event);
      await noteAudienceChanged(deps, event.noteId);
      return;
    case 'note.trashed':
    case 'note.restored':
      await noteAudienceChanged(deps, event.noteId);
      return;
    case 'note.status_changed':
      // 検索の並びに使う印だけが変わった。埋め込みは作り直さず、だれにも知らせない
      await reindexNote(deps, event.noteId);
      return;
    case 'note.owner_changed':
      // 索引と閲覧の記録は持ち主を写しているので、いまの持ち主に直す。中身も見せる相手も変わらないので、埋め込みは作り直さず、リンクやメンションも知らせない
      await reindexNote(deps, event.noteId);
      await changeViewsOwner(deps, event.noteId);
      return;
    case 'note.first_shared':
      await notifyFirstShared(deps, event.noteId);
      return;
    case 'note.purged':
      // ノートを完全に消した。索引はゴミ箱に移したときに外し、フィードの項目は見せるときに除くので、
      // いいね・コメント・修正提案・編集画面から頼んだレビューと人に頼んだ原稿の確認（どちらも本文の写しを含む）・ブックマーク・ミュート・閲覧の記録と集計・リンクのカードを消す。意味検索の節は、予約したジョブがノートがないのを見て外す
      await deps.semantic.reserve(event.noteId, deps.clock.now());
      await deps.likes.removeAll(event.noteId);
      await deps.bookmarks.removeAll(event.noteId);
      await deps.follows.removeNote(event.noteId);
      await deps.comments.removeAll(event.noteId);
      await deps.suggestions.removeAll(event.noteId);
      await deps.reviews.removeAll(event.noteId);
      await deps.peerReviews.removeAll(event.noteId);
      await deps.views.removeAll(event.noteId);
      await reserveLinkCards(deps, event.noteId, 'note');
      return;
    case 'note.revision_created':
      // 版は下書きの履歴で、検索とフィードには公開した内容だけを入れる。草はイベントを受けず、版をノートのモジュールの口で数える
      return;
    case 'comment.posted':
      await notifyComment(deps, event.commentId);
      await reserveLinkCards(deps, event.noteId, 'comment');
      return;
    case 'comment.edited':
      await notifyEditedComment(deps, event.commentId);
      await reserveLinkCards(deps, event.noteId, 'comment');
      return;
    case 'comment.deleted':
      await reserveLinkCards(deps, event.noteId, 'comment');
      return;
    case 'note.liked':
      await notifyLike(deps, event.noteId, event.userId);
      return;
    case 'comment.liked':
      await notifyCommentLike(deps, event.commentId, event.userId);
      return;
    case 'suggestion.changed':
      await notifySuggestion(deps, event.noteId, event.suggestionId);
      return;
    case 'peer_review.requested':
    case 'peer_review.confirmed':
      // 頼まれた人と書き手に知らせるためのイベント。知らせる処理がまだないので、何もせずに配り終える
      return;
    case 'attachment.content_read':
      // 添付ファイルの中身を読めた。文字は添付のモジュールの口で読み直して索引に入れる。どのノートが使うかはノートの索引が持つので、ノートは作り直さない
      await reindexAttachment(deps, event.attachmentId);
      return;
    case 'attachment.deleted':
      await deps.search.removeAttachment(event.attachmentId);
      return;
  }
}

/**
 * アウトボックスのイベントを配る（ジョブ処理が 1 秒おきに呼ぶ）。いま配れるものが尽きるまで続け、配った数と、受け取る側が失敗したイベントを返す。
 * 受け取る側の失敗では投げず、ほかのイベントを配り続ける（失敗したイベントの扱いは EventOutbox.deliver）。DB の障害は投げる。
 * 時刻は始めたときのものを使い続けるので、この回に失敗したイベントはこの回にはもう試さず、必ず終わる。
 * ほかの配信の途中なら何もしない
 */
export async function deliverEvents(deps: EventDeps & Stoppable): Promise<DeliveryResult> {
  const now = deps.clock.now();
  const total: DeliveryResult = { delivered: 0, failed: [] };
  for (;;) {
    const batch = await deps.outbox.deliver(DELIVERY_BATCH, now, (event) =>
      handleEvent(deps, event),
    );
    total.delivered += batch.delivered;
    total.failed.push(...batch.failed);
    if (deps.stopping?.aborted || (batch.delivered === 0 && batch.failed.length === 0)) {
      return total;
    }
  }
}

/** 配り終えたイベントを残しておく日数 */
const KEEP_DELIVERED_DAYS = 30;

/** 配り終えて KEEP_DELIVERED_DAYS 日たったイベントを消し、消した数を返す（ジョブ処理が毎時呼ぶ） */
export function purgeDeliveredEvents({
  outbox,
  clock,
}: {
  outbox: Pick<EventOutbox, 'deleteDelivered'>;
  clock: Clock;
}): Promise<number> {
  return outbox.deleteDelivered(
    new Date(clock.now().getTime() - KEEP_DELIVERED_DAYS * 24 * 60 * 60 * 1000),
  );
}
