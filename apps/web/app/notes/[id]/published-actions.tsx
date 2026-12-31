'use client';

import { safe } from '@orpc/client';
import { memo, useEffect, useState } from 'react';
import { browserApi, type Note } from '../../../lib/api';
import { rememberWrite } from '../../../lib/own-writes';
import { useNoteWords } from '../../../lib/use-note-words';
import { textLink } from '../../styles';
import { OutdatedButton } from './outdated-button';
import { PickNoteButton } from './pick-note-button';

interface Marks {
  handle: string;
  outdated: boolean;
  successor: Note['successor'];
  /** 自分の情報を取れなければ null（選んでいるかが分からないので、選ぶボタンを出さない） */
  picked: boolean | null;
}

async function readMarks(id: string): Promise<Marks | null> {
  const note = await safe(browserApi.notes.get({ id, format: 'none' }));
  if (note.error !== null) return null;
  const { handle } = note.data.author;
  const owner = await safe(browserApi.users.get({ handle }));
  return {
    handle,
    successor: note.data.successor,
    outdated: note.data.status === 'outdated',
    picked: owner.error === null ? owner.data.pickedNotes.some((picked) => picked.id === id) : null,
  };
}

/**
 * 書く画面で、公開したノートに持ち主が付ける印（まず読んでほしい・情報が古い）。
 * 書く画面のまま初めて公開したり、公開と一緒に「情報が古い」をやめたり、ほかの画面で変えて戻ったりするので、公開した版（revision）が
 * 変わるたびと、画面がまた出たときに読む。読めなければ、違う状態を見せないよう出さない。
 * ただし解除が競合した直後は、断られた理由と再確認の手段を残す。
 * 書く画面は 1 文字打つたびに描き直すので、memo で一緒に描き直さない
 */
export const PublishedActions = memo(function PublishedActions({
  id,
  revision,
}: {
  id: string;
  revision: number;
}) {
  const { displayTitle } = useNoteWords();
  const [conflict, setConflict] = useState<{
    id: string;
    revision: number;
    rejected: string | null;
  } | null>(null);
  const retrying = conflict?.id === id && conflict.revision === revision;
  const [marks, setMarks] = useState<Marks | null>(null);
  /** この画面で変えた回数。変える前に読み始めた遅い応答で戻さないよう、変えたら読み直す */
  const [changes, setChanges] = useState(0);
  const settled = (change: Partial<Marks>) => {
    setMarks((before) => before && { ...before, ...change });
    setChanges((count) => count + 1);
    // 離れて出る読む画面と一覧の印も合わせる
    rememberWrite(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision か changes が変わったら読み直す
  useEffect(() => {
    let current = true;
    void readMarks(id).then((now) => {
      if (current && (now !== null || !retrying)) setMarks(now);
    });
    return () => {
      current = false;
    };
  }, [id, revision, changes, retrying]);
  return (
    marks !== null && (
      <>
        {marks.picked !== null && (
          <PickNoteButton
            id={id}
            handle={marks.handle}
            picked={marks.picked}
            onChange={(picked) => settled({ picked })}
          />
        )}
        <OutdatedButton
          key={revision}
          id={id}
          outdated={marks.outdated}
          successorId={marks.successor?.id ?? null}
          onConflict={() => {
            setConflict({ id, revision, rejected: marks.successor?.id ?? null });
            setChanges((count) => count + 1);
          }}
          onChange={(outdated) => {
            setConflict(null);
            settled({ outdated });
          }}
        />
        {retrying &&
          marks.outdated &&
          marks.successor &&
          marks.successor.id !== conflict.rejected && (
            <a
              className={`${textLink} wrap-anywhere`}
              href={`/notes/${marks.successor.id}`}
              target="_blank"
              rel="noopener"
            >
              {displayTitle(marks.successor.title)}
            </a>
          )}
      </>
    )
  );
});
