import {
  type CommentQuote,
  type CommentThread,
  canEditComment,
  commentPage,
  commentThreads,
  type DeletedComment,
  isReplyTarget,
  type LiveComment,
  liveComment,
  type StoredComment,
  seenComment,
  visibleQuote,
} from '../domain/comment.js';
import { type LikeState, NO_LIKES } from '../domain/like.js';
import { authorTypeOf, type Viewer } from '../domain/note.js';
import type {
  AttachmentRepository,
  Clock,
  CommentRepository,
  IdempotencyKey,
  IdGenerator,
  KeyedComment,
  MarkdownRenderer,
  NewComment,
  NoteRepository,
  UserRepository,
} from '../ports/index.js';
import type { SetLikeResult } from './likes.js';
import { canCitePublishedRevision, getNote, listRevisions, resolversFor } from './notes.js';

/** コメントの操作が使う接続口。ノートを読めるかは、ノートのモジュールの公開している口（NoteRepository）で確かめる */
export interface CommentDeps {
  comments: CommentRepository;
  notes: NoteRepository;
  markdown: Pick<MarkdownRenderer, 'render'>;
  users: Pick<UserRepository, 'findActiveByHandles'>;
  attachments: Pick<AttachmentRepository, 'findUploaded'>;
  ids: IdGenerator;
  clock: Clock;
}

/**
 * コメント id の本文を HTML にし、本文で呼んだ人を取り出す。変換はノートを公開するときと同じで、内部リンクは書いた人に読める公開したノートに解決する。
 * 同じページのノートの本文やほかのコメントと重ならないよう、HTML の id にはコメントの ID を前に付ける。
 * 変換しきれなければ null（MarkdownRenderer.render と同じ）
 */
async function renderComment(
  deps: Pick<CommentDeps, 'notes' | 'markdown' | 'users' | 'attachments'>,
  viewer: Viewer,
  id: string,
  body: string,
): Promise<Pick<NewComment, 'html' | 'mentionedUserIds'> | null> {
  const rendered = await deps.markdown.render(body, resolversFor(deps, viewer.userId), {
    idPrefix: `comment-${id}-`,
  });
  return (
    rendered && { html: rendered.html, mentionedUserIds: rendered.mentions.map((m) => m.userId) }
  );
}

/**
 * コメントの引用（本文から選んだ文）のうち、選んだときの版を viewer が読めないものから、前後の文字と位置を除く。
 * 選んだ文は書いた人がコメントに載せたものだが、前後の文字は画面に出ないので、
 * 除かなければ、ほかの人に見せていない版の中身が、書いた人の知らないうちに伝わる
 */
async function withoutUnseenContext(
  deps: Pick<CommentDeps, 'notes'>,
  viewer: Viewer,
  noteId: string,
  comments: StoredComment[],
): Promise<StoredComment[]> {
  if (comments.every((c) => c.quote === null)) return comments;
  const history = await listRevisions(deps, viewer, noteId);
  const readable = new Set(history?.revisions.map((r) => r.number));
  return comments.map((c) =>
    c.quote === null ? c : { ...c, quote: visibleQuote(c.quote, readable.has(c.quote.revision)) },
  );
}

/** viewer から見た、1 つのコメントのいいね */
const likeStateOf = async (
  deps: Pick<CommentDeps, 'comments'>,
  viewer: Viewer,
  id: string,
): Promise<LikeState> => (await deps.comments.likesOf([id], viewer.userId)).get(id) ?? NO_LIKES;

/**
 * 一覧の 1 ページで返す本文と HTML の大きさの上限（バイト）。本文の長さにもコメントの数にも上限がないので、全部を 1 度に返すと、
 * 長いコメントの多いノートを何人かが開いただけで、API のメモリーを使い切る
 */
const COMMENT_PAGE_SIZE = 4 * 1024 * 1024;

export type ListCommentsResult =
  | {
      kind: 'listed';
      threads: CommentThread[];
      /** 続きを読むときの after。続きがなければ null */
      next: string | null;
      /** ほかのページのものも含む、削除していないコメントと返信の数 */
      count: number;
      /** CommentRepository.versionOf。先頭のページだけで、続きのページでは null */
      version: string | null;
    }
  /** 読めないノート（getNote が null） */
  | { kind: 'not_found' }
  /** after が、このノートのコメントでない */
  | { kind: 'invalid_after' };

/**
 * ノートのコメントの一覧（GET /notes/{id}/comments）の 1 ページ。返信には必ず返信先を添える（ページへの入れ方は commentPage）
 */
export async function listComments(
  deps: Pick<CommentDeps, 'comments' | 'notes'>,
  viewer: Viewer,
  noteId: string,
  { after, limit }: { after: string | null; limit: number },
): Promise<ListCommentsResult> {
  const note = await getNote(deps, viewer, noteId);
  if (note === null) return { kind: 'not_found' };
  // 数より先に読む。間にコメントが増えても、数と合わない古い値が残り、公開範囲の変更の照合で断られる。
  // 逆にすると、数に入れずに見せたコメントまで、確かめたことになる
  const version = after === null ? await deps.comments.versionOf(note.id) : null;
  const page = commentPage(await deps.comments.listPlaces(note.id), {
    after,
    limit,
    maxSize: COMMENT_PAGE_SIZE,
  });
  if (page === null) return { kind: 'invalid_after' };
  const found = new Map((await deps.comments.findMany(page.ids)).map((c) => [c.id, c]));
  const comments = page.ids.flatMap((id) => found.get(id) ?? []);
  const [seen, likes] = await Promise.all([
    withoutUnseenContext(deps, viewer, note.id, comments),
    deps.comments.likesOf(
      comments.map((c) => c.id),
      viewer.userId,
    ),
  ]);
  const { next, count } = page;
  return { kind: 'listed', threads: commentThreads(seen, viewer, likes), next, count, version };
}

export type PostCommentResult =
  | { kind: 'posted'; comment: LiveComment }
  | { kind: 'not_found' }
  /** 持ち主が、このノートのコメントを受け付けないようにしている */
  | { kind: 'closed' }
  | { kind: 'invalid_parent' }
  /** 本文から選んだ文を返信に付けたか、選んだ文の版が、書く人の読める公開した版でない */
  | { kind: 'invalid_quote' }
  /** 本文を変換しきれなかった（MarkdownRenderer.render が null） */
  | { kind: 'too_complex' }
  /** 同じ人が同じ Idempotency-Key を、中身の違う投稿ですでに使っていた */
  | { kind: 'key_reused' }
  /** 送り直しで、先に書いたコメントが、書いたあとに編集・削除されていた。current はいまのコメント */
  | { kind: 'changed'; current: LiveComment | DeletedComment };

/**
 * 同じ Idempotency-Key の投稿がすでに書かれていたときの結果。書いたあとに編集・削除されていれば、
 * いまの内容を投稿の結果として返さない
 */
async function replayed(
  deps: Pick<CommentDeps, 'comments'>,
  viewer: Viewer,
  { fingerprint, comment }: KeyedComment,
  idempotency: IdempotencyKey | null,
): Promise<PostCommentResult> {
  if (fingerprint !== idempotency?.fingerprint) return { kind: 'key_reused' };
  const likes = await likeStateOf(deps, viewer, comment.id);
  if (comment.editedAt !== null || comment.deletedAt !== null) {
    return { kind: 'changed', current: seenComment(comment, viewer, likes) };
  }
  return { kind: 'posted', comment: liveComment(comment, viewer, likes) };
}

/**
 * コメントを書く（POST /notes/{id}/comments）。読めるノートなら持ち主も書け、トークン経由なら AI のコメントとする。
 * 読めないノートは not_found、コメントを受け付けないノートは持ち主でも closed。parentId が同じノートの削除していない返信でないコメントでなければ invalid_parent。
 * quote（本文から選んだ文）は、返信に付けるか、版が書く人の読める公開した版でなければ invalid_quote。
 * 選んだ文が本当にその版の本文にあるかは調べない。調べるには、画面と同じ文字の取り出し方を API にも持つことになり、ずれると正しい引用まで断るため。
 * 本文はここで HTML に変換し、変換しきれなければ too_complex で何も書かない。
 * 変換には時間がかかるので、その間に読めなくなったか受け付けなくなっていないかを、書く直前にもう一度確かめる。
 * idempotency の key で同じ人がすでに書いていれば、新しく書かず、通知のもとになるイベントも出さない（replayed）。
 * 受け付けるか・返信先の確かめと変換より前に key を引くので、書いたあとに受け付けなくなっても、返信先が削除されていても、送り直しは先のコメントを返す
 */
export async function postComment(
  deps: CommentDeps,
  viewer: Viewer,
  noteId: string,
  input: { body: string; parentId: string | null; quote: CommentQuote | null },
  idempotency: IdempotencyKey | null,
): Promise<PostCommentResult> {
  const note = await getNote(deps, viewer, noteId);
  if (note === null) return { kind: 'not_found' };
  if (idempotency !== null) {
    const existing = await deps.comments.findByIdempotencyKey(viewer.userId, idempotency.key);
    if (existing !== null) return replayed(deps, viewer, existing, idempotency);
  }
  if (!note.acceptsComments) return { kind: 'closed' };
  if (input.parentId !== null) {
    const parent = await deps.comments.findById(input.parentId);
    if (!isReplyTarget(parent, note.id)) return { kind: 'invalid_parent' };
  }
  if (input.quote !== null) {
    if (input.parentId !== null) return { kind: 'invalid_quote' };
    const { revision } = input.quote;
    if (!(await canCitePublishedRevision(deps, viewer, note.id, revision))) {
      return { kind: 'invalid_quote' };
    }
  }
  const id = deps.ids.newId();
  const rendered = await renderComment(deps, viewer, id, input.body);
  if (rendered === null) return { kind: 'too_complex' };
  const latest = await getNote(deps, viewer, noteId);
  if (latest === null) return { kind: 'not_found' };
  if (!latest.acceptsComments) return { kind: 'closed' };
  const added = await deps.comments.add({
    id,
    noteId: note.id,
    parentId: input.parentId,
    authorId: viewer.userId,
    authorType: authorTypeOf(viewer),
    body: input.body,
    ...rendered,
    quote: input.quote,
    at: deps.clock.now(),
    idempotency,
  });
  if (added.kind === 'exists') return replayed(deps, viewer, added, idempotency);
  // コメントの行が消えるのは、ノートを完全に消したときだけ
  if (added.kind === 'parent_gone') return { kind: 'not_found' };
  return { kind: 'posted', comment: liveComment(added.comment, viewer, NO_LIKES) };
}

/** viewer が読めるノートのコメント。削除したものも返す。ないか、そのノートを読めなければ null */
async function findReachable(
  deps: Pick<CommentDeps, 'comments' | 'notes'>,
  viewer: Viewer,
  id: string,
): Promise<StoredComment | null> {
  const comment = await deps.comments.findById(id);
  return comment && (await getNote(deps, viewer, comment.noteId)) && comment;
}

/**
 * viewer が自分のコメントとして変えてよいか。ないか、そのノートを読めなければ not_found、
 * 書いた本人でなければ（ノートの持ち主や管理者でも）forbidden
 */
async function checkOwnComment(
  deps: Pick<CommentDeps, 'comments' | 'notes'>,
  viewer: Viewer,
  id: string,
): Promise<'ok' | 'not_found' | 'forbidden'> {
  const comment = await findReachable(deps, viewer, id);
  if (comment === null) return 'not_found';
  return canEditComment(comment, viewer) ? 'ok' : 'forbidden';
}

export type EditCommentResult =
  | { kind: 'edited'; comment: LiveComment }
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  /** もとにしたコメントを、ほかの画面が先に書き直していた。何も変えていない。current はいまのコメント */
  | { kind: 'changed'; current: LiveComment }
  /** 本文を変換しきれなかった（MarkdownRenderer.render が null） */
  | { kind: 'too_complex' };

/**
 * 自分のコメントの本文を書き直す（PATCH /comments/{id}）。削除したコメントは not_found。変換しきれなければ too_complex で変えない。
 * baseVersion は書き直しのもとにしたコメントの版で、いまと違えば changed で変えない
 */
export async function editComment(
  deps: Pick<CommentDeps, 'comments' | 'notes' | 'markdown' | 'users' | 'attachments' | 'clock'>,
  viewer: Viewer,
  id: string,
  { body, baseVersion }: { body: string; baseVersion: number },
): Promise<EditCommentResult> {
  const own = await checkOwnComment(deps, viewer, id);
  if (own !== 'ok') return { kind: own };
  const rendered = await renderComment(deps, viewer, id, body);
  if (rendered === null) return { kind: 'too_complex' };
  // 変換には時間がかかるので、その間に読めなくなっていないかを、書く直前にもう一度確かめる
  const stillOwn = await checkOwnComment(deps, viewer, id);
  if (stillOwn !== 'ok') return { kind: stillOwn };
  const at = deps.clock.now();
  const edited = await deps.comments.edit(id, { body, ...rendered, at, baseVersion });
  if (edited === null) return { kind: 'not_found' };
  const comment = edited.kind === 'changed' ? edited.current : edited.comment;
  const live = liveComment(comment, viewer, await likeStateOf(deps, viewer, comment.id));
  return edited.kind === 'changed'
    ? { kind: 'changed', current: live }
    : { kind: 'edited', comment: live };
}

export type DeleteCommentResult =
  { kind: 'deleted' } | { kind: 'changed' } | { kind: 'not_found' } | { kind: 'forbidden' };

/** 自分のコメントを削除する（DELETE /comments/{id}）。もう削除していても deleted（何度送っても同じ結果） */
export async function deleteComment(
  deps: Pick<CommentDeps, 'comments' | 'notes' | 'clock'>,
  viewer: Viewer,
  id: string,
  baseVersion: number,
): Promise<DeleteCommentResult> {
  const own = await checkOwnComment(deps, viewer, id);
  if (own !== 'ok') return { kind: own };
  return { kind: await deps.comments.softDelete(id, deps.clock.now(), baseVersion) };
}

/**
 * コメントにいいねを付ける（liked が true）か取り消す（false）（PUT / DELETE /comments/{id}/like）。何度送っても同じ結果になる。
 * 自分のコメントにも、コメントを受け付けなくしたノートのコメントにも付けられる。
 * ないコメント、削除したコメント、読めないノートのコメントは not_found
 */
export async function setCommentLike(
  deps: Pick<CommentDeps, 'comments' | 'notes' | 'clock'>,
  viewer: Viewer,
  id: string,
  liked: boolean,
): Promise<SetLikeResult> {
  const comment = await findReachable(deps, viewer, id);
  if (comment === null || comment.deletedAt !== null) return { kind: 'not_found' };
  const { userId } = viewer;
  if (liked) {
    const added = await deps.comments.like({ commentId: comment.id, userId, at: deps.clock.now() });
    if (!added) return { kind: 'not_found' };
  } else {
    await deps.comments.unlike(comment.id, userId);
  }
  return { kind: 'ok', likes: await likeStateOf(deps, viewer, comment.id) };
}
