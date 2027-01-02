import type { AuthorType } from './note.js';
import { nextRetryAt } from './retry.js';
import type { FeedKind } from './revision.js';

/**
 * 更新と同じトランザクションでアウトボックスに記録するイベント。
 * 種類は、出す処理を入れるときに足す
 */
export type DomainEvent =
  | { type: 'note.revision_created'; noteId: string; revisionId: string }
  | {
      type: 'note.published';
      noteId: string;
      revisionId: string;
      /** フィードに流すなら、その種類。流さなければ null */
      feed: FeedKind | null;
      /** 公開した版を書いたのが人か AI か */
      authorType: AuthorType;
      /** その人が初めてほかの人に見せるノートで、フィードにも流す公開か（はじめての投稿） */
      firstPost: boolean;
      /** 公開ノートとしての公開か */
      shared: boolean;
      /** 公開した時刻（ISO 8601）。イベントは JSON で記録するので、文字列で持つ */
      at: string;
    }
  /**
   * 公開範囲か、読める人に指定した人を変えた。feed は、公開中の版をここで初めてほかの人に見せ、フィードに流すときだけ付ける。
   * 公開したときの項目は、公開ノートの項目として流していないので、ほかの人には見せないため
   */
  | {
      type: 'note.visibility_changed';
      noteId: string;
      feed?: { revisionId: string; kind: FeedKind; authorType: AuthorType; at: string };
    }
  /** 「この情報は古い」の印を付けたか外した。中身も見せる相手も変わらない */
  | { type: 'note.status_changed'; noteId: string }
  /** 持ち主が替わった。ほかの人に見せる中身は変わらない */
  | { type: 'note.owner_changed'; noteId: string }
  /**
   * 初めてほかの人に見せた（公開ノートとして公開したか、公開したあとに公開ノートにした）。1 つのノートで 1 回だけ、note.published か
   * note.visibility_changed と一緒に記録する
   */
  | { type: 'note.first_shared'; noteId: string }
  /** ゴミ箱に移した */
  | { type: 'note.trashed'; noteId: string }
  /** ゴミ箱から戻した */
  | { type: 'note.restored'; noteId: string }
  /** ゴミ箱から完全に消した。ノートを外部キーにしないほかのモジュールの行（いいね、コメント、ブックマーク、閲覧の記録）は、これを受けて消す */
  | { type: 'note.purged'; noteId: string }
  /** コメントを書いた。コメントの保存の口が、書くのと同じトランザクションで記録する */
  | { type: 'comment.posted'; noteId: string; commentId: string }
  /** コメントを編集した。コメントの保存の口が、編集と同じトランザクションで記録する */
  | { type: 'comment.edited'; noteId: string; commentId: string }
  /** コメントを削除した。コメントの保存の口が、削除と同じトランザクションで記録する */
  | { type: 'comment.deleted'; noteId: string; commentId: string }
  /** いいねを付けた。いいねの保存の口が、付いていなかったときだけ、付けるのと同じトランザクションで記録する */
  | { type: 'note.liked'; noteId: string; userId: string }
  /** コメントにいいねを付けた。コメントの保存の口が、note.liked と同じ決まりで記録する */
  | { type: 'comment.liked'; noteId: string; commentId: string; userId: string }
  /** 修正提案を足したか、閉じた（反映・見送り・対応済み・取り下げ）。修正提案の保存の口が、書くのと同じトランザクションで記録する。だれに知らせるかは notifySuggestion が決める */
  | { type: 'suggestion.changed'; noteId: string; suggestionId: string }
  /** 原稿の確認を人に頼んだ（頼んだ人ごとに 1 つ）。依頼の保存の口が、足すのと同じトランザクションで記録する */
  | { type: 'peer_review.requested'; noteId: string; reviewId: string }
  /** 頼まれた人が確認済みにした。依頼の保存の口が、初めて確認済みにするのと同じトランザクションで記録する */
  | { type: 'peer_review.confirmed'; noteId: string; reviewId: string }
  /** 添付ファイルの中身を読めた。添付ファイルの保存の口が、読んだ結果を書くのと同じトランザクションで記録する */
  | { type: 'attachment.content_read'; attachmentId: string }
  /** 使われない添付を消した。添付ファイルの保存の口が、消すのと同じトランザクションで記録する */
  | { type: 'attachment.deleted'; attachmentId: string };

/**
 * 配る順序の鍵。同じ鍵のイベントは記録した順に配り、前のイベントの再試行を待つ。
 * 違う鍵のイベントは待たせない。ノートの状態を変えたイベントはノートごとにそろえる。コメントといいねと修正提案と原稿の確認の依頼と、初めてほかの人に見せたことは、通知とリンクのカードを用意するだけなので 1 件ごと（コメントは書いたもの・編集・削除を同じ鍵）に分け、
 * 通知を作れなくても、同じノートの非公開化やゴミ箱の反映を待たせない
 */
export function orderKeyOf(event: DomainEvent): string {
  switch (event.type) {
    case 'note.revision_created':
    case 'note.published':
    case 'note.visibility_changed':
    case 'note.status_changed':
    case 'note.owner_changed':
    case 'note.trashed':
    case 'note.restored':
    case 'note.purged':
      return `note:${event.noteId}`;
    case 'note.first_shared':
      return `first_shared:${event.noteId}`;
    case 'comment.posted':
    case 'comment.edited':
    case 'comment.deleted':
      return `comment:${event.commentId}`;
    case 'note.liked':
      return `like:${event.noteId}:${event.userId}`;
    case 'comment.liked':
      return `like:${event.commentId}:${event.userId}`;
    case 'suggestion.changed':
      return `suggestion:${event.suggestionId}`;
    case 'peer_review.requested':
    case 'peer_review.confirmed':
      return `peer_review:${event.reviewId}`;
    case 'attachment.content_read':
    case 'attachment.deleted':
      return `attachment:${event.attachmentId}`;
  }
}

/** イベントの対象。管理者が、どれの反映に失敗したかを見分けるのに使う */
export interface EventTarget {
  kind: 'note' | 'comment' | 'attachment';
  id: string;
}

export function eventTarget(event: DomainEvent): EventTarget {
  switch (event.type) {
    case 'comment.posted':
    case 'comment.edited':
    case 'comment.deleted':
    case 'comment.liked':
      return { kind: 'comment', id: event.commentId };
    case 'attachment.content_read':
    case 'attachment.deleted':
      return { kind: 'attachment', id: event.attachmentId };
    default:
      return { kind: 'note', id: event.noteId };
  }
}

/** 続けて失敗した回数ごとの、次に試すまでの待ち時間（分）。使い切ったら隔離する */
const DELIVERY_RETRY_MINUTES = [1, 2, 4, 8, 16, 32, 60, 60, 60];

/** 続けて attempts 回失敗したイベントを、次に試す時刻。上限まで失敗していれば null（隔離して、もう試さない） */
export const nextDeliveryAt = (attempts: number, now: Date): Date | null =>
  nextRetryAt(DELIVERY_RETRY_MINUTES, attempts, now);
