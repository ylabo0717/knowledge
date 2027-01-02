import type { NoteDraft, NoteOwner, Viewer } from './note.js';

/**
 * 人に頼む、下書きの確認。書き手が選んだ人に、頼んだときの原稿だけを見せる。返ってきたコメントと修正提案は、ほかの案と同じく
 * 書き手が 1 件ずつ決める（domain/suggestion.ts）。編集画面から AI に頼むレビュー（domain/review.ts）とは別のもの。
 * 頼んでいる間も、確認が済んでも、書き手はいつでも書いて公開できる
 */
export interface PeerReview {
  id: string;
  noteId: string;
  manuscriptId: string;
  /** 原稿にした下書きのバージョン番号 */
  version: number;
  /** 頼んだ人。頼んだときのノートの持ち主 */
  owner: NoteOwner;
  /** 頼まれた人 */
  reviewer: NoteOwner;
  /** 依頼文。なければ null */
  message: string | null;
  createdAt: Date;
  state: PeerReviewState;
}

/** canceled からは戻らない。確認のあとで取り消しても（原稿を見せるのをやめても）、確認したことは残す */
export type PeerReviewState =
  | { kind: 'requested' }
  | { kind: 'confirmed'; at: Date }
  | { kind: 'canceled'; at: Date; confirmedAt: Date | null };

/**
 * 頼んだときの下書きの写し。1 回に頼んだ人の全員で 1 つで、作ったら書き換えない。
 * 同じバージョンでも、別に頼んだときは使い回さない。リンク先と見せてよいファイルは、だれがいつ頼んだかで変わるため
 */
export interface ReviewManuscript {
  id: string;
  noteId: string;
  version: number;
  title: string;
  /** Markdown の原文 */
  body: string;
  /** 頼んだときに、公開と同じ変換をした HTML */
  html: string;
}

/** 1 つのノートで、取り消していない依頼の数。書き手の一覧は全部をまとめて返すので、際限なく増やさない */
export const PEER_REVIEWS_MAX = 100;

/** 頼まれた人の一覧で返す、確認済みの依頼の数。一覧は全部をまとめて返すので、済んだものを際限なく並べない */
export const CONFIRMED_PEER_REVIEWS_LISTED = 100;

/** 依頼を見せてよいかを決める、いまのノート */
type NoteNow = Pick<NoteDraft, 'ownerId' | 'deletedAt'>;

/** 依頼を見せてよいかを決める、依頼の中身 */
export interface PeerReviewAccess extends Pick<PeerReview, 'id' | 'state'> {
  owner: Pick<NoteOwner, 'id'>;
  reviewer: Pick<NoteOwner, 'id'>;
}

/**
 * いまの持ち主が頼んだ依頼か。原稿は、頼んだ人の公開していない文を含むので、ノートを引き継いだ人には、依頼があることも見せない
 * （引き継ぎで見えなくする範囲は、NoteRepository の transferNotes と同じ考え）
 */
export const isRequestedByOwner = (
  { ownerId }: Pick<NoteNow, 'ownerId'>,
  { owner }: Pick<PeerReviewAccess, 'owner'>,
): boolean => owner.id === ownerId;

/**
 * 頼まれた人が、依頼と原稿とそのファイルを読めるか。読む所はどれもこれで決め、だめなら、ない依頼と同じに答える。
 * 管理者にも特例はない。利用者の無効化は認証で止まる
 */
export const canReadPeerReview = (
  note: NoteNow,
  review: Omit<PeerReviewAccess, 'id'>,
  { userId }: Pick<Viewer, 'userId'>,
): boolean =>
  review.reviewer.id === userId &&
  review.state.kind !== 'canceled' &&
  note.deletedAt === null &&
  isRequestedByOwner(note, review);

/** 確認したあとの状態。もう確認したか、取り消した依頼は変えない */
export const confirmed = (state: PeerReviewState, at: Date): PeerReviewState =>
  state.kind === 'requested' ? { kind: 'confirmed', at } : state;

/** 取り消したあとの状態。もう取り消した依頼は変えない */
export const canceled = (state: PeerReviewState, at: Date): PeerReviewState =>
  state.kind === 'canceled'
    ? state
    : { kind: 'canceled', at, confirmedAt: state.kind === 'confirmed' ? state.at : null };

type Text = Pick<ReviewManuscript, 'title' | 'body'>;

/** 原稿と、いまの下書きの題と本文が同じか。バージョン番号では、内容を変えずに保存しただけでも変わったことになる */
export const sameManuscript = (manuscript: Text, now: Text): boolean =>
  manuscript.title === now.title && manuscript.body === now.body;
