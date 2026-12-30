import type { ApiClient, CommentThread } from './api';

/** 一覧の続きを後ろに足す。返信の途中から続くページは、返信先をもう一度先頭に入れて返すので、1 つにまとめる */
function append(threads: CommentThread[], more: CommentThread[]): CommentThread[] {
  const last = threads.at(-1);
  const [first, ...rest] = more;
  if (last === undefined || first === undefined || last.id !== first.id)
    return [...threads, ...more];
  const replies = [...last.replies, ...first.replies];
  return [...threads.slice(0, -1), { ...first, replies } as CommentThread, ...rest];
}

/**
 * コメントの一覧を、続きのページもすべて読む。1 度に返せる大きさには上限がある（GET /notes/{id}/comments）。
 * read は cursor（先頭なら undefined）のページを読む
 */
export async function allComments(
  read: (cursor?: string) => ReturnType<ApiClient['comments']['list']>,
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
