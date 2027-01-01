import type { Viewer } from '../domain/note.js';
import type { NoteRepository, RestrictedNote } from '../ports/index.js';

/** 同じ人たちのノートを 1 つにまとめる前に読むノートの数。毎週同じ人に公開していても、ほかの人たちを選べるだけ読む */
const NOTES_READ = 50;
/** 返す数 */
const GROUPS = 5;

/**
 * 「指定した人だけ」に公開した自分のノートの、読める人たち（GET /me/recent-readers）。新しいノートと同じ人をまとめて選ぶのに使う。
 * いま有効な人だけを、公開した日時の新しい順に返す。同じ人たちのノートは、新しいほうの 1 つだけにする
 */
export async function recentReaders(
  deps: { notes: Pick<NoteRepository, 'listOwnRestricted'> },
  viewer: Viewer,
): Promise<RestrictedNote[]> {
  const seen = new Set<string>();
  const groups: RestrictedNote[] = [];
  for (const note of await deps.notes.listOwnRestricted(viewer.userId, NOTES_READ)) {
    const readers = note.readers.filter(({ disabled }) => !disabled);
    const key = readers
      .map(({ id }) => id)
      .toSorted()
      .join();
    if (readers.length === 0 || seen.has(key)) continue;
    seen.add(key);
    groups.push({ ...note, readers });
  }
  return groups.slice(0, GROUPS);
}
