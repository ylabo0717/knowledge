/**
 * ノートのコメント。反応のモジュールのもの。
 * 返信は 1 段だけ。本文はノートと同じ Markdown で書き、書いたとき（投稿と編集）に HTML に変換して一緒に持つ
 */

import { type LikeState, NO_LIKES } from './like.js';
import type { AuthorType, NoteOwner, Viewer } from './note.js';

/**
 * コメントが指す、ノートの本文の文。読む人が選んだ文字（exact）と、同じ文字がいくつもある本文で見分けるための前後の文字、
 * 選んだときに読んでいた公開中の版の番号を持つ（W3C の TextQuoteSelector と同じ考え方）。
 * 同じ文が複数ある場合だけ、その版での位置も持つ。取消線は選択した文の先頭からの範囲。空配列は取消線なし、省略は不明
 */
export interface CommentQuote {
  exact: string;
  prefix: string;
  suffix: string;
  revision: number;
  start?: number;
  strikes?: [number, number][];
}

/**
 * 通知の一覧とメールは平文なので、取り消した金額などを本文と同じ Markdown の印で囲む。
 * 前後の文や引用元の位置は含めない
 */
export function plainQuote({ exact, strikes }: CommentQuote): string {
  let text = '';
  let previous = 0;
  for (const [from, to] of strikes ?? []) {
    text += `${exact.slice(previous, from)}~~${exact.slice(from, to)}~~`;
    previous = to;
  }
  return text + exact.slice(previous);
}

/** 引用として載せた文字とその取消線以外は、選択元の版を読める人だけに見せる */
export function visibleQuote(quote: CommentQuote, readable: boolean): CommentQuote {
  if (readable) return quote;
  const { start: _, ...rest } = quote;
  return { ...rest, prefix: '', suffix: '' };
}

/**
 * 保存したコメント。削除したものも行を残し、deletedAt が入って本文は空になる（返信が残っているコメントの場所を示すため）
 */
export interface StoredComment {
  id: string;
  noteId: string;
  /** 返信先のコメント。返信でなければ null。返信先は同じノートの返信でないコメント */
  parentId: string | null;
  author: NoteOwner;
  authorType: AuthorType;
  /** Markdown の原文。削除したコメントは空 */
  body: string;
  /** body を書いたときに変換・無害化した HTML。削除したコメントは空 */
  html: string;
  /** body で呼んだ人（@ユーザー名）の ID。重複なし。html と同じく書いたときに決めたもの。削除したコメントは空 */
  mentionedUserIds: string[];
  /** 本文から選んだ文。選ばずに書いたコメント・返信・削除したコメントは null */
  quote: CommentQuote | null;
  createdAt: Date;
  /** 最後に編集した日時。編集していなければ null */
  editedAt: Date | null;
  /** 削除した日時。削除していなければ null */
  deletedAt: Date | null;
}

/** 一覧のページを決めるのに要ることだけ。本文は、長いコメントが多くても読まずに済むよう、大きさだけを持つ */
export interface CommentPlace {
  id: string;
  parentId: string | null;
  deleted: boolean;
  /** 本文と HTML の大きさ（バイト） */
  size: number;
}

/** 読む人がそのコメントにできること。編集と削除は書いた本人だけで、ノートの持ち主や管理者でもほかの人のものはできない */
export interface CommentPermissions {
  edit: boolean;
}

/** 読む人に見せる、削除していないコメント */
export interface LiveComment {
  id: string;
  deleted: false;
  parentId: string | null;
  author: NoteOwner;
  authorType: AuthorType;
  body: string;
  html: string;
  quote: CommentQuote | null;
  createdAt: Date;
  editedAt: Date | null;
  likes: LikeState;
  permissions: CommentPermissions;
}

/** 削除したコメントの印。本文と書いた人は見せない */
export interface DeletedComment {
  id: string;
  deleted: true;
  createdAt: Date;
}

/**
 * ノートのコメントの一覧の 1 件。返信でないコメントと、その削除していない返信（古い順）。
 * 削除したコメントは、削除していない返信があるときだけ印で並ぶ
 */
export type CommentThread =
  | (LiveComment & { replies: LiveComment[] })
  | (DeletedComment & { replies: [LiveComment, ...LiveComment[]] });

/** viewer がコメントを編集・削除できるか。書いた本人だけ */
export function canEditComment(comment: Pick<StoredComment, 'author'>, viewer: Viewer): boolean {
  return comment.author.id === viewer.userId;
}

/** 削除していないコメントを、viewer に見せる形にする */
export function liveComment(comment: StoredComment, viewer: Viewer, likes: LikeState): LiveComment {
  const { id, parentId, author, authorType, body, html, quote, createdAt, editedAt } = comment;
  return {
    id,
    deleted: false,
    parentId,
    author,
    authorType,
    body,
    html,
    quote,
    createdAt,
    editedAt,
    likes,
    permissions: { edit: canEditComment(comment, viewer) },
  };
}

const deletedMark = ({ id, createdAt }: StoredComment): DeletedComment => ({
  id,
  deleted: true,
  createdAt,
});

/** コメントを viewer に見せる形にする。削除していれば、本文と書いた人のない印にする */
export function seenComment(
  comment: StoredComment,
  viewer: Viewer,
  likes: LikeState,
): LiveComment | DeletedComment {
  return comment.deletedAt === null ? liveComment(comment, viewer, likes) : deletedMark(comment);
}

/** 返信を、返信先の ID ごとにまとめる。並びは変えない */
function repliesByParent<T extends { parentId: string | null }>(
  items: readonly T[],
): Map<string, T[]> {
  const byParent = new Map<string, T[]>();
  for (const item of items) {
    if (item.parentId === null) continue;
    const siblings = byParent.get(item.parentId);
    if (siblings) siblings.push(item);
    else byParent.set(item.parentId, [item]);
  }
  return byParent;
}

/**
 * 一覧の 1 ページに入れるコメント。並びは、返信でないコメントの後ろにその返信を続けたもの（places はどれも古い順）。
 * 一覧に出さないもの（削除した返信と、削除していない返信のない削除したコメント）は数えずに、after の次から limit 件まで、
 * 大きさの合計が maxSize を超えないところまで入れる。1 件で超えるコメントも読めるよう、1 件は必ず入れる。
 * 返信の途中から始まるページには、どのコメントへの返信か分かるよう、返信先も先頭に入れる。返信先は数えない
 * （大きさに数えると、長いコメントへの返信が 1 ページに 1 件ずつになる）。
 * after のコメントは、前のページを読んだあとに削除されていてもよい（行は残る）。places になければ null
 */
export function commentPage(
  places: readonly CommentPlace[],
  { after, limit, maxSize }: { after: string | null; limit: number; maxSize: number },
): { ids: string[]; next: string | null; count: number } | null {
  const repliesOf = repliesByParent(places);
  const tops = places.filter((p) => p.parentId === null);
  const ordered = tops.flatMap((top) => {
    const replies = repliesOf.get(top.id) ?? [];
    const shown = !top.deleted || replies.some((r) => !r.deleted);
    return [{ ...top, top, shown }, ...replies.map((r) => ({ ...r, top, shown: !r.deleted }))];
  });
  const from = after === null ? 0 : ordered.findIndex((p) => p.id === after) + 1;
  if (after !== null && from === 0) return null;
  const rest = ordered.slice(from).filter((p) => p.shown);
  const first = rest[0];
  const parent = first !== undefined && first.id !== first.top.id ? [first.top] : [];
  const page: CommentPlace[] = [];
  let size = 0;
  for (const place of rest) {
    size += place.size;
    if (page.length === limit || (page.length > 0 && size > maxSize)) break;
    page.push(place);
  }
  const ids = [...parent, ...page].map((p) => p.id);
  return {
    ids,
    next: page.length < rest.length ? (ids.at(-1) ?? null) : null,
    count: places.filter((p) => !p.deleted).length,
  };
}

/**
 * ノートのコメント（古い順）を、返信でないコメントごとに返信をまとめた一覧にする。並びは変えない。
 * 削除した返信は返さず、削除したコメントは削除していない返信があるときだけ印で残す。
 * likes はコメントの ID ごとの、viewer から見たいいね。いいねのないコメントは含めない
 */
export function commentThreads(
  comments: StoredComment[],
  viewer: Viewer,
  likes: ReadonlyMap<string, LikeState>,
): CommentThread[] {
  const live = (c: StoredComment) => liveComment(c, viewer, likes.get(c.id) ?? NO_LIKES);
  const replies = repliesByParent(comments.filter((c) => c.deletedAt === null));
  return comments.flatMap((c): CommentThread[] => {
    if (c.parentId !== null) return [];
    const own = (replies.get(c.id) ?? []).map(live);
    if (c.deletedAt === null) return [{ ...live(c), replies: own }];
    const [first, ...rest] = own;
    if (first === undefined) return [];
    return [{ ...deletedMark(c), replies: [first, ...rest] }];
  });
}

/** parent に noteId のノートで返信できるか。返信は 1 段だけで、同じノートの削除していない返信でないコメントにだけ付ける */
export function isReplyTarget(parent: StoredComment | null, noteId: string): boolean {
  return (
    parent !== null &&
    parent.noteId === noteId &&
    parent.parentId === null &&
    parent.deletedAt === null
  );
}
