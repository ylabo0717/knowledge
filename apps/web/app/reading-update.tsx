'use client';

import { useSyncExternalStore } from 'react';
import { updatedSinceRead } from '../lib/reading-marks';
import { readingStorage } from '../lib/reading-storage';
import { newBadge } from './styles';

function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener('pageshow', refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener('pageshow', refresh);
  };
}

/** 未読はノートごとに決まる。読んだ版が分かる端末では、既読のまま見つけられるようにする。 */
export function ReadingUpdate({
  viewerId,
  noteId,
  revision,
  label,
}: {
  viewerId: string;
  noteId: string;
  revision: number | null | undefined;
  label: string;
}) {
  const updated = useSyncExternalStore(
    subscribe,
    () => updatedSinceRead(readingStorage(), viewerId, noteId, revision, Date.now()),
    () => false,
  );
  return updated && <span className={newBadge}>{label}</span>;
}
