import type { OwnNote } from './api';

// 続きを読んだときにも同じノートが再び現れる。選んだときのバージョンを黙って置き換えない。
export function changedSelections(
  selected: ReadonlyMap<string, number>,
  page: Pick<OwnNote, 'id' | 'version'>[],
) {
  return page
    .filter((note) => selected.has(note.id) && selected.get(note.id) !== note.version)
    .map((note) => note.id);
}
