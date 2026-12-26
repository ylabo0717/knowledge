'use client';

import { useEffect, useState } from 'react';
import { useNoteWords } from '../lib/use-note-words';

/**
 * 一覧のカードの日時。「3 時間前」のように短く出し、正確な日時は title（ポインターを重ねたとき）と time の dateTime で示す。
 * サーバーとブラウザーで時計が違うので、最初の描画は正確な日時で出し、ブラウザーで描いたあとに短い言い方へ替える
 */
export function RelativeTime({ iso }: { iso: string }) {
  const { formatDateTime, relativeTime } = useNoteWords();
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => setNow(new Date()), []);
  const exact = formatDateTime(iso);
  return (
    // title のツールチップが出るよう、カード全体に広げた題のリンク（NoteItem）より上に置く
    <time dateTime={iso} title={exact} className="relative">
      {now === null ? exact : relativeTime(iso, now)}
    </time>
  );
}
