import { ORPCError } from '@orpc/client';
import type { NoteSummary } from './api';

type Selection = Pick<NoteSummary, 'id' | 'title' | 'updatedAt'>;

/**
 * 本は常に最新版を読むので、選び直しが必要なのは初めて入れる章だけ。
 * 選んだ内容を確認できない章も止める。通信やログインの失敗は選び直しても直らないので呼び出し元に返す。
 */
export async function changedSelection<T extends Selection>(
  notes: readonly T[],
  original: readonly string[],
  read: (id: string) => Promise<{ updatedAt: string }>,
) {
  for (const note of notes) {
    if (original.includes(note.id)) continue;
    try {
      const latest = await read(note.id);
      if (latest.updatedAt !== note.updatedAt) return note;
    } catch (error) {
      if (error instanceof ORPCError && (error.status === 403 || error.status === 404)) return note;
      throw error;
    }
  }
  return null;
}
