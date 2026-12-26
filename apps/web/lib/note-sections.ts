/**
 * 読む画面の、本文の下の欄の見出しの id。「:」は見出しのアンカー（packages/markdown の slugify）が残さない文字なので、
 * 本文に「# Comments」があっても重ならない。通知のメールのリンク（packages/core の usecases/notifications.ts）も COMMENTS_ID を指す
 */
export const COMMENTS_ID = 'note:comments';
export const BACKLINKS_ID = 'note:backlinks';
export const BOOKS_ID = 'note:books';
export const DRAFT_LINKS_ID = 'note:draft-links';

/** 読む画面の、1 つのコメント（か、削除した印）の id。コメントのリンク（lib/comment-link.ts）で着く所 */
export const commentAnchor = (commentId: string): string => `note:comment-${commentId}`;

/** ノートの読む画面の、コメントの欄へのパス */
export const commentsPath = (noteId: string): string =>
  `/notes/${encodeURIComponent(noteId)}#${COMMENTS_ID}`;

/** 変換した本文（html）に、そのアンカーの要素があるか */
export const holdsAnchor = (html: string, anchor: string): boolean =>
  html.includes(` id="${anchor}"`);
