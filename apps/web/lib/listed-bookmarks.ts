import type { NoteSummary } from './api';

/**
 * 一覧のカードに出すブックマークの初期の状態（ブックマークしているノートの ID）。
 * 並べたノートのうち公開したもの（まだ公開していないノートはブックマークできない）の ID を重ねずにまとめ、
 * lookup（GET /me/bookmarks/contains）で 1 回だけ問い合わせる。カードの数だけ API を呼ばない。公開したノートがなければ呼ばない
 */
export async function listedBookmarks(
  notes: Pick<NoteSummary, 'id' | 'published'>[],
  lookup: (noteIds: string[]) => Promise<{ noteIds: string[] }>,
): Promise<ReadonlySet<string>> {
  const noteIds = [...new Set(notes.filter((note) => note.published).map((note) => note.id))];
  if (noteIds.length === 0) return new Set();
  return new Set((await lookup(noteIds)).noteIds);
}
