'use client';

import { isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { CopyIcon } from '../../../components/ui/icons';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { rememberWrite } from '../../../lib/own-writes';
import { type PendingMove, startMove } from '../../../lib/pending-move';
import { settlePendingSaves } from '../../../lib/pending-saves';
import { Failure } from '../../failure-message';
import { actionButton } from '../../styles';

/**
 * 自分のノートを開いたときに、履歴や Markdown と並べる「複製」。同じ内容の下書きを作り、その書く画面へ移る。
 * 書く画面から戻ってすぐに押しても書いた分が抜けないよう、先にこのノートの保存が済むのを待つ（lib/pending-saves.ts）。
 * 待つ間にほかのページへ移っていれば飛ばさない（lib/pending-move.ts）。作った下書きは自分のノートの一覧に残る
 */
export function DuplicateNoteButton({ id }: { id: string }) {
  const t = useTranslations('DuplicateNote');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * 作ろうとしている複製の Idempotency-Key。できたと分かるまで変えず、応答が届かずに押し直しても 2 つ作らない。
   * ほかの画面へ移って戻ったら捨てる。その間にこのノートを書き換えていると、同じ key では書き換える前の複製が開くため
   */
  const key = useRef<string | null>(null);
  const move = useRef<PendingMove | null>(null);
  // 複製したあとか、待つ間に離れたこの画面に「戻る」で来たとき（effect がやり直される）に呼ぶ
  const shownAgain = useEffectEvent(() => {
    key.current = null;
    if (move.current === null) setPending(false);
    else move.current = startMove();
  });
  useEffect(() => shownAgain(), []);

  async function duplicate() {
    // disabled にするとフォーカスが外れるので、送っている間に押しても何もしないことで、2 つ作るのを防ぐ
    if (pending) return;
    move.current = startMove();
    setPending(true);
    setError(null);
    const failed = (message: string) => {
      move.current = null;
      setPending(false);
      setError(message);
    };
    if (!(await settlePendingSaves(id))) return failed(t('unsaved'));
    key.current ??= crypto.randomUUID();
    const result = await safe(
      browserApi.notes.duplicate({
        params: { id },
        headers: { 'idempotency-key': key.current },
      }),
    );
    // API が答えたなら、作れたか断られたかが決まっている。次に押したら新しい複製にする
    if (result.error === null || isDefinedError(result.error)) key.current = null;
    if (result.error !== null) return failed(errorMessage(result.error, t('failed')));
    const stands = move.current.stands();
    move.current = null;
    rememberWrite(stands);
    if (stands) router.push(`/notes/${result.data.id}/edit`);
    else setPending(false);
  }

  return (
    <>
      <button
        type="button"
        aria-disabled={pending}
        title={t('guide')}
        onClick={duplicate}
        className={actionButton}
      >
        <CopyIcon />
        {t('duplicate')}
      </button>
      <span
        role="status"
        className="relative order-last basis-full text-meta text-muted empty:absolute"
      >
        {pending && t('pending')}
      </span>
      {error !== null && (
        <div className="order-last basis-full">
          <Failure>{error}</Failure>
        </div>
      )}
    </>
  );
}
