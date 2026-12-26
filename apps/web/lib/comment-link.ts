import { paramText } from './text-search';

/**
 * コメントのリンク。開くと、読む画面でそのコメントへ移る。
 * 節へのリンクと同じく、# ではなく検索の値で指す。# はサーバーに届かないので、ログインを挟むと行き先が失われるため
 */
export const commentLinkPath = (noteId: string, commentId: string): string =>
  `/notes/${encodeURIComponent(noteId)}?${new URLSearchParams({ comment: commentId })}`;

/** 読む画面の URL の検索の値（Next.js の searchParams）から、リンクが指すコメントの ID を読む。なければ null */
export const parseCommentLink = ({
  comment,
}: Record<string, string | string[] | undefined>): string | null => paramText(comment) ?? null;
