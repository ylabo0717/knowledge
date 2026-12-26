import type { ComponentProps } from 'react';
import { useNoteWords } from '../lib/use-note-words';
import { MutableNote, MuteCardButton } from './mutable-note';
import { NoteItem } from './note-item';

/**
 * トップの一覧（すべての更新・フィード・フォロー中）の 1 件。ほかの人の公開したノートなら、カードの上でミュートできるようにする。
 * ミュートは、流れてくるノートをトップから除くためのものなので、検索やブックマークのように自分で開いた一覧のカードには付けない。
 * viewerId は見ている人（取れなければ null で、自分のノートか分からないのでボタンを出さない）
 */
export function HomeNoteItem({
  viewerId,
  ...item
}: Omit<ComponentProps<typeof NoteItem>, 'frame' | 'action'> & { viewerId: string | null }) {
  const { displayTitle } = useNoteWords();
  const { note } = item;
  if (viewerId === null || note.author.id === viewerId || !note.published) {
    return <NoteItem {...item} />;
  }
  return (
    <NoteItem
      {...item}
      frame={(card) => (
        <MutableNote id={note.id} title={displayTitle(note.title)}>
          {card}
        </MutableNote>
      )}
      action={<MuteCardButton />}
    />
  );
}
