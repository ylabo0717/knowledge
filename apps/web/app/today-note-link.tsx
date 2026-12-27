'use client';

import { type ReactNode, useSyncExternalStore } from 'react';
import { CalendarIcon } from '../components/ui/icons';
import { browserApi } from '../lib/api';
import { isNewNotePath } from '../lib/note-display';
import { findTodayNote, isoDay, TODAY_NOTE_PATH } from '../lib/own-notes';
import { newNoteMove } from './new-note-link';
import { SettledLink } from './settled-link';
import { ownNotesShortcut } from './styles';

/**
 * 今日のメモへの移り方。まだなければ新しいノートを開くので、ヘッダーの「書く」と同じく原稿を作り直させる。
 * あるノートへ移るときは作り直させない。作り直すと、いまの書く画面が空になり、戻って打つと別のノートができる。
 * 行き先は押すたびにここで調べる。TODAY_NOTE_PATH に移ると、ルーターが前に開いたときの行き先を持っていて、書き始めたあとも新しいノートを開く
 */
export const todayNoteMove = {
  refusal: 'today' as const,
  onLeave: (to: string) => {
    if (isNewNotePath(to)) newNoteMove.onLeave();
  },
  destination: (clickedAt: Date) => findTodayNote(browserApi, clickedAt),
};

const today = () => isoDay.format(new Date());

function watchDay(change: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function refresh() {
    clearTimeout(timer);
    const midnight = Date.parse(`${today()}T00:00:00+09:00`);
    timer = setTimeout(refresh, midnight + 86_400_000 - Date.now());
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

export function TodayDate() {
  // 先読みした日のまま表示しないよう、日付はブラウザーで開いてから出す。
  const date = useSyncExternalStore(watchDay, today, () => '');
  return date && <time dateTime={date}>{date}</time>;
}

/** 自分のノートの絞り込みの上に置く「今日のメモ」 */
export function TodayNoteLink({ children }: { children: ReactNode }) {
  return (
    <SettledLink
      href={TODAY_NOTE_PATH}
      prefetch={false}
      className={ownNotesShortcut}
      {...todayNoteMove}
    >
      <CalendarIcon />
      <span>
        {children} <TodayDate />
      </span>
    </SettledLink>
  );
}
