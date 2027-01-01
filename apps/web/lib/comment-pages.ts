import type { ApiClient, CommentThread } from './api';

type CommentList = Awaited<ReturnType<ApiClient['comments']['list']>>;

/** 一覧の続きを後ろに足す。返信の途中から続くページは、返信先をもう一度先頭に入れて返すので、1 つにまとめる */
function append(threads: CommentThread[], more: CommentThread[]): CommentThread[] {
  const last = threads.at(-1);
  const [first, ...rest] = more;
  if (last === undefined || first === undefined || last.id !== first.id)
    return [...threads, ...more];
  const replies = [...last.replies, ...first.replies];
  return [...threads.slice(0, -1), { ...first, replies } as CommentThread, ...rest];
}

/** ページを開いたときに出す、先頭のページのコメント。continues は、画面が続きを読むか。embed は、コメントにカードを埋める */
export async function firstComments(
  list: Pick<CommentList, 'comments' | 'nextCursor'>,
  embed: (threads: CommentThread[]) => Promise<CommentThread[]>,
): Promise<{ threads: CommentThread[]; continues: boolean }> {
  return { threads: await embed(list.comments), continues: list.nextCursor !== null };
}

/** 一覧のコメントと返信を、上から順に並べたもの。削除の印は除く */
export const writtenComments = (threads: CommentThread[]) =>
  threads.flatMap((thread) => (thread.deleted ? thread.replies : [thread, ...thread.replies]));

/**
 * コメントの一覧を、続きのページもすべて読む。1 度に返せる大きさには上限がある（GET /notes/{id}/comments）。
 * read は cursor（先頭なら undefined）のページを読む
 */
export async function allComments(
  read: (cursor?: string) => Promise<CommentList>,
): Promise<CommentThread[]> {
  let threads: CommentThread[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    threads = append(threads, page.comments);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return threads;
}
