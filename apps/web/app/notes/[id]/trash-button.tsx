'use client';

import { isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { TrashIcon } from '../../../components/ui/icons';
import { Tooltip } from '../../../components/ui/tooltip';
import { browserApi, type NoteDraft } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import type { ChosenPeople } from '../../../lib/audience';
import { type PendingMove, startMove } from '../../../lib/pending-move';
import { settlePendingSaves } from '../../../lib/pending-saves';
import { publicationAudience } from '../../../lib/restricted-audience';
import { rememberTrashed } from '../../../lib/trashed-notes';
import { Failure } from '../../failure-message';

/**
 * 書く画面の「ゴミ箱に移す」。ゴミ箱から戻せるので、確かめずに移してゴミ箱の画面へ移る。
 * 移したノートは書き込めないので、先にこのノートの書く画面の保存が済むのを待つ（lib/pending-saves.ts。ほかのノートの保存は待たない）。
 * 保存できなければ移さない（移したあとの保存は断られ、書いた分がゴミ箱のノートに残らない）。
 * 押してから移り終えるまで（移せなければ戻るまで）を onMovingChange で知らせ、書く画面はそのあいだ打たせない。
 * 移したノートは戻すまで読めないので、履歴を置き換え、ブラウザーの「戻る」でその画面に戻らないようにする。
 * 前の履歴に残ったそのノートの画面に「戻る」で来たときも、ゴミ箱の画面へ移す（app/trashed-note.tsx）。
 * 待つ間にほかのページへ移っていれば飛ばさない（lib/pending-move.ts）。
 * どちらでも画面を読み直し、「戻る」で前の一覧に来たときに、移したノートが残らないようにする
 */
export function TrashButton({
  publishing,
  savedNote,
  id,
  visibility,
  publishedRevision,
  trashScope,
  people,
  onMovingChange,
}: Pick<NoteDraft, 'id' | 'visibility' | 'publishedRevision' | 'trashScope'> & {
  publishing: boolean;
  savedNote: () => Pick<NoteDraft, 'id' | 'version'> | { id: null };
  people: ChosenPeople;
  onMovingChange: (moving: boolean) => void;
}) {
  const t = useTranslations('TrashButton');
  // 公開前でも共同編集者は下書きを読める
  const shared =
    people.coEditors.some((person) => !person.disabled) ||
    (publishedRevision !== null && publicationAudience({ ...people, visibility }).closed === 'no');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [pending, setPendingState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setPending = (moving: boolean) => {
    setPendingState(moving);
    onMovingChange(moving);
  };

  /** 移し終えるのを待っている間の操作。待っていなければ null */
  const move = useRef<PendingMove | null>(null);
  const moved = useRef(false);
  // 隠れて残ったこの画面に「戻る」で来たとき（effect がやり直される）に呼ぶ
  const shownAgain = useEffectEvent(() => {
    // まだ待っている間に帰ってきたら、離れたことを取り消し、移し終えたらゴミ箱の画面へ移す
    if (move.current !== null) move.current = startMove();
    // 移したあとなら、元に戻したノートを使えるよう押せる状態に戻す。移した直後には戻さない。
    // ほかのページを読み込んでいる間はこの画面がまだ見えていて、打っても保存できない
    if (!moved.current) return;
    moved.current = false;
    setPending(false);
  });
  useEffect(() => shownAgain(), []);

  async function moveToTrash() {
    move.current = startMove();
    setPending(true);
    setError(null);
    const saved = (await settlePendingSaves(id)) ? savedNote() : null;
    if (saved?.id !== id) {
      move.current = null;
      setPending(false);
      setError(t(saved === null ? 'unsaved' : 'changed'));
      return;
    }
    const result = await safe(
      browserApi.notes.trash({
        params: { id },
        headers: { 'if-match': `"${saved.version}:${publishedRevision ?? 0}:${trashScope}"` },
      }),
    );
    const stands = move.current.stands();
    move.current = null;
    // ほかの画面で先に移していても、ゴミ箱の画面に出る
    const gone = isDefinedError(result.error) && result.error.code === 'NOT_FOUND';
    if (result.error !== null && !gone) {
      setPending(false);
      setError(
        isDefinedError(result.error) && result.error.code === 'CONFLICT'
          ? t('changed')
          : errorMessage(result.error, t('failed')),
      );
      return;
    }
    rememberTrashed(id);
    moved.current = true;
    if (stands) router.replace('/trash');
    router.refresh();
  }

  return (
    <>
      <Tooltip
        tip={shared ? t('impact') : null}
        trigger={
          <Button
            size="small"
            onClick={moveToTrash}
            disabled={pending || publishing}
            data-agent-confirm={t('agent')}
          >
            <TrashIcon />
            {t('trash')}
          </Button>
        }
      />
      {error && <Failure className="order-last m-0 basis-full">{error}</Failure>}
    </>
  );
}
