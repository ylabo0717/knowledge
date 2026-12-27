import Link from 'next/link';
import type { NoteSummary } from '../../lib/api';
import { useNoteWords } from '../../lib/use-note-words';
import { OutdatedMark } from '../outdated-mark';
import { aiBadge, badge } from '../styles';

/** 自分のノートの題（読む画面へのリンク）と、公開範囲（公開なら出さない）・古い情報・AI の印 */
export function OwnNoteTitle({ note }: { note: NoteSummary }) {
  const { aiLabel, displayTitle, t } = useNoteWords();
  const ai = aiLabel(note);
  return (
    <>
      <Link href={`/notes/${encodeURIComponent(note.id)}`}>
        #{note.number} {displayTitle(note.title)} <OutdatedMark status={note.status} />
      </Link>
      {/* 名前が「題 非公開 AI」と区切れるよう、印の前に空白を置く */}
      {note.visibility !== 'public' && (
        <>
          {' '}
          <span className={`${badge} ml-1 whitespace-nowrap`}>{t(note.visibility)}</span>
        </>
      )}
      {ai && (
        <>
          {' '}
          <span className={`${aiBadge} ml-1 whitespace-nowrap`} title={ai}>
            AI
          </span>
        </>
      )}
    </>
  );
}
