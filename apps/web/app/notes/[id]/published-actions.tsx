'use client';

import { safe } from '@orpc/client';
import { memo, useEffect, useState } from 'react';
import { browserApi } from '../../../lib/api';
import { rememberWrite } from '../../../lib/own-writes';
import { OutdatedButton } from './outdated-button';
import { PickNoteButton } from './pick-note-button';

interface Marks {
  handle: string;
  outdated: boolean;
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
    outdated: note.data.status === 'outdated',
    picked: owner.error === null ? owner.data.pickedNotes.some((picked) => picked.id === id) : null,
  };
}

/**
 * 書く画面で、公開したノートに持ち主が付ける印（まず読んでほしい・情報が古い）。
 * 書く画面のまま初めて公開したり、公開と一緒に「情報が古い」をやめたり、ほかの画面で変えて戻ったりするので、公開した版（revision）が
 * 変わるたびと、画面がまた出たときに読む。読めなければ、違う状態を見せないよう出さない。
 * 書く画面は 1 文字打つたびに描き直すので、memo で一緒に描き直さない
 */
export const PublishedActions = memo(function PublishedActions({
  id,
  revision,
}: {
  id: string;
  revision: number;
}) {
  const [marks, setMarks] = useState<Marks | null>(null);
  /** この画面で変えた回数。変えたら読み直し、届いた値をいまの印に合わせておく。前の値のままだと、あとの読み直しで元の値に戻ったことに気づけない（useServerValue） */
  const [changes, setChanges] = useState(0);
  const settled = () => {
    setChanges((count) => count + 1);
    // 離れて出る読む画面と一覧の印も合わせる
    rememberWrite(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision か changes が変わったら読み直す
  useEffect(() => {
    let current = true;
    void readMarks(id).then((now) => {
      if (current) setMarks(now);
    });
    return () => {
      current = false;
    };
  }, [id, revision, changes]);
  if (marks === null) return null;
  return (
    <>
      {marks.picked !== null && (
        <PickNoteButton id={id} handle={marks.handle} initial={marks.picked} onSettled={settled} />
      )}
      <OutdatedButton id={id} initial={marks.outdated} onSettled={settled} />
    </>
  );
});
