'use client';

import { safe } from '@orpc/client';
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { CalendarIcon } from '../components/ui/icons';
import { browserApi, type OwnNote } from '../lib/api';
import { isNewNotePath } from '../lib/note-display';
import { findTodayNote, sharedDraftText, TODAY_NOTE_PATH, todayNote } from '../lib/own-notes';
import { dayIn, nextDayStart } from '../lib/site-time';
import { useNoteWords } from '../lib/use-note-words';
import { NewNoteLink, newNoteMove } from './new-note-link';
import { SettledLink } from './settled-link';
import { actionLink, ownNotesShortcut, textLink } from './styles';

/**
 * 今日のメモへの移り方。まだなければ新しいノートを開くので、ヘッダーの「書く」と同じく原稿を作り直させる。
 * あるノートへ移るときは作り直させない。作り直すと、いまの書く画面が空になり、戻って打つと別のノートができる。
 * 行き先は押すたびにここで調べる。TODAY_NOTE_PATH に移ると、ルーターが前に開いたときの行き先を持っていて、書き始めたあとも新しいノートを開く
 */
export function useTodayNoteMove() {
  const { timeZone } = useNoteWords();
  return {
    refusal: 'today' as const,
    onLeave: (to: string) => {
      if (isNewNotePath(to)) newNoteMove.onLeave();
    },
    destination: (clickedAt: Date) => findTodayNote(browserApi, clickedAt, timeZone),
  };
}

function watchDay(timeZone: string, change: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function refresh() {
    clearTimeout(timer);
    const now = new Date();
    timer = setTimeout(refresh, nextDayStart(now, timeZone).getTime() - now.getTime());
    change();
  }
  refresh();
  // スリープ中に午前 0 時のタイマーが動かなかったときも、画面に戻った時点で日付を合わせる。
  document.addEventListener('visibilitychange', refresh);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', refresh);
  };
}

export function useTodayDate() {
  const { timeZone } = useNoteWords();
  return useSyncExternalStore(
    useCallback((change) => watchDay(timeZone, change), [timeZone]),
    () => dayIn(new Date(), timeZone),
    () => '',
  );
}

function useTodayPreview() {
  const date = useTodayDate();
  const words = useNoteWords();
  const [preview, setPreview] = useState<{ date: string; people: OwnNote['coEditors'] }>();
  useEffect(() => {
    if (!date) return;
    // 別の画面で共有相手が変わるので、戻るたびに確認する。前の日や前の照合の応答は使わない。
    let latest = 0;
    async function refresh() {
      const request = ++latest;
      const result = await safe(todayNote(browserApi, date));
      if (request === latest && result.error === null)
        setPreview({ date, people: result.data?.coEditors });
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      latest++;
      window.removeEventListener('focus', refresh);
    };
  }, [date]);
  const shared = sharedDraftText(preview?.date === date ? preview.people : undefined, words);
  return {
    shared,
    content: (
      <>
        {date && <time dateTime={date}>{date}</time>}
        {shared && <span className="wrap-anywhere block text-meta">{shared}</span>}
      </>
    ),
    words,
  };
}
export function TodayDate() {
  return useTodayPreview().content;
}

/** 自分のノートの絞り込みの上に置く「今日のメモ」 */
export function TodayNoteLink({ children }: { children: ReactNode }) {
  const { shared, content, words } = useTodayPreview();
  const move = useTodayNoteMove();
  return (
    <div className="grid min-w-0">
      <SettledLink href={TODAY_NOTE_PATH} prefetch={false} className={ownNotesShortcut} {...move}>
        <CalendarIcon />
        <span>
          {children} {content}
        </span>
      </SettledLink>
      {shared && (
        <NewNoteLink className={`${actionLink} ${textLink} px-3 text-meta`}>
          {words.t('personalDraft')}
        </NewNoteLink>
      )}
    </div>
  );
}
