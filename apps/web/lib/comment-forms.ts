import type { CommentThread, NoteComment } from './api';

/** 開いている書く欄。comment は、開いたときに画面に出ていた、返信先のコメントか編集するコメント */
export interface OpenForm {
  kind: 'reply' | 'edit';
  comment: NoteComment;
}

const byCreatedAt = (a: { createdAt: string }, b: { createdAt: string }) =>
  Date.parse(a.createdAt) - Date.parse(b.createdAt);

/** replies に、編集している返信 comment がなければ足す */
const withReply = (replies: NoteComment[], comment: NoteComment): NoteComment[] =>
  replies.some((r) => r.id === comment.id) ? replies : [...replies, comment].toSorted(byCreatedAt);

/**
 * 読み直した一覧 threads に、書く欄を開いたまま、ほかの画面で削除されて一覧から消えたコメントを足す。
 * 足さないと、書く欄がコメントと一緒に画面から消えて、書きかけが失われる。
 * 返信を書いている先は削除した印（deleted: true）にし、編集しているコメントは編集を始めたときの内容のまま残す
 */
export function withOpenForms(
  threads: CommentThread[],
  forms: readonly OpenForm[],
): CommentThread[] {
  const shown = new Map(threads.map((thread) => [thread.id, thread]));
  for (const { kind, comment } of forms) {
    const id = comment.parentId ?? comment.id;
    const thread = shown.get(id) ?? {
      id,
      deleted: true,
      createdAt: comment.createdAt,
      replies: [],
    };
    if (kind === 'reply') shown.set(id, thread);
    else if (comment.parentId !== null) {
      shown.set(id, { ...thread, replies: withReply(thread.replies, comment) });
    } else shown.set(id, thread.deleted ? { ...comment, replies: thread.replies } : thread);
  }
  return [...shown.values()].toSorted(byCreatedAt);
}
