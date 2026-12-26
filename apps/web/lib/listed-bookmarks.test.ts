import { describe, expect, it, vi } from 'vitest';
import { listedBookmarks } from './listed-bookmarks';

describe('一覧のカードのブックマークの初期の状態（listedBookmarks）', () => {
  it('並べた公開したノートの ID を重ねずにまとめ、1 回だけ問い合わせる', async () => {
    const lookup = vi.fn(async (noteIds: string[]) => ({
      noteIds: noteIds.filter((id) => id !== 'b'),
    }));
    const notes = [
      { id: 'a', published: true },
      { id: 'b', published: true },
      // フィードは同じノートの「新規」と「更新」を並べることがある
      { id: 'a', published: true },
      { id: 'c', published: true },
    ];
    expect(await listedBookmarks(notes, lookup)).toEqual(new Set(['a', 'c']));
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith(['a', 'b', 'c']);
  });

  it('まだ公開していないノートは問い合わせない（ブックマークできない）。公開したノートがなければ呼ばない', async () => {
    const lookup = vi.fn(async (noteIds: string[]) => ({ noteIds }));
    expect(await listedBookmarks([{ id: 'draft', published: false }], lookup)).toEqual(new Set());
    expect(await listedBookmarks([], lookup)).toEqual(new Set());
    expect(lookup).not.toHaveBeenCalled();

    await listedBookmarks(
      [
        { id: 'draft', published: false },
        { id: 'a', published: true },
      ],
      lookup,
    );
    expect(lookup).toHaveBeenCalledWith(['a']);
  });
});
