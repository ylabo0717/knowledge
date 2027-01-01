import type { Viewer } from '../domain/note.js';
import { type RelationPlaces, relationPlacesIn } from '../domain/relation-place.js';
import type { NoteRepository } from '../ports/index.js';

type PublishedPlaces = RelationPlaces & { revision: number };

/**
 * 相手のノートの公開中の版の番号と、そこから関係の根拠を探す関数を読む。viewer が読めなければ null。
 * 同じ相手が続く間は読み直さない。本文は長いことがあるので、いくつも抱えないよう、最後に読んだ 1 件だけを覚える
 */
export function publishedPlaces(
  notes: Pick<NoteRepository, 'findPublishedBodies'>,
  viewer: Viewer,
): (noteId: string) => Promise<PublishedPlaces | null> {
  let last: { noteId: string; places: PublishedPlaces | null } | undefined;
  return async (noteId) => {
    if (last?.noteId !== noteId) {
      const [body] = await notes.findPublishedBodies([noteId], viewer.userId);
      last = {
        noteId,
        places: body ? { revision: body.revision, ...relationPlacesIn(body) } : null,
      };
    }
    return last.places;
  };
}
