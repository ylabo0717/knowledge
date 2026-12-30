import { useTranslations } from 'next-intl';
import type { ComponentProps } from 'react';
import { useNoteWords } from '../lib/use-note-words';
import { MutableNote, MuteCardButton } from './mutable-note';
import { NoteItem } from './note-item';
import { ReadingUpdate } from './reading-update';

/**
 * トップの一覧（すべての更新・未読・フィード・フォロー中）の 1 件。ほかの人の公開したノートなら、カードの上でミュートできるようにする。
 * ミュートは、流れてくるノートをトップから除くためのものなので、検索やブックマークのように自分で開いた一覧のカードには付けない。
 * viewerId は見ている人（取れなければ null で、自分のノートか分からないのでボタンを出さない）
 */
export function HomeNoteItem({
  viewerId,
  publishedRevision,
  ...item
}: Omit<ComponentProps<typeof NoteItem>, 'frame' | 'action' | 'readingUpdate'> & {
  viewerId: string | null;
  publishedRevision?: number | null;
  followedRevision?: number | null;
}) {
  const t = useTranslations('NoteItem');
  const { displayTitle } = useNoteWords();
  const { note } = item;
  if (viewerId === null || note.author.id === viewerId || !note.published) {
    return <NoteItem {...item} />;
  }
  // 古い掲載のカードも開くのはいまの公開版。掲載当時の版とは比べない。
  const revision = item.feed?.publishedRevision ?? item.followedRevision ?? publishedRevision;
  return (
    <NoteItem
      {...item}
      readingUpdate={
        revision != null && (
          <ReadingUpdate
            viewerId={viewerId}
            noteId={note.id}
            revision={revision}
            label={t('updatedSinceRead')}
          />
        )
      }
      frame={(card) => (
        <MutableNote id={note.id} title={displayTitle(note.title)}>
          {card}
        </MutableNote>
      )}
      action={<MuteCardButton />}
    />
  );
}
