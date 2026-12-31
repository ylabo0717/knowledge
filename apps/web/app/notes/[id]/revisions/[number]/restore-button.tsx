'use client';

import { isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../../../../components/ui/alert-dialog';
import { UndoIcon, XIcon } from '../../../../../components/ui/icons';
import { browserApi } from '../../../../../lib/api';
import { useApiErrorMessage } from '../../../../../lib/api-error-message';
import { startMove } from '../../../../../lib/pending-move';
import { settlePendingSaves } from '../../../../../lib/pending-saves';
import { Failure } from '../../../../failure-message';
import { actions } from '../../../../styles';

/**
 * 版の全文の画面の、持ち主と共同編集者の「このバージョンに戻す」。下書きを書き換えるので、ダイアログで確かめてから戻し、書く画面へ移る。
 * いまの下書きが変更履歴に残るよう、先にこのノートの書く画面の保存が済むのを待ち、保存できなければ戻さない（TrashButton と同じ）。
 * 下書きがもうこの版と同じでも、API は何もせずに下書きを返すので、同じく書く画面へ移る。
 * 待つ間に「戻る」などでほかのページへ移っていれば、書く画面へは飛ばさない（lib/pending-move.ts）。
 * 戻した内容は下書きにしか入らず、ほかの人に見えるものは変わらないので、AI エージェントの操作も人に確かめない
 */
export function RestoreButton({
  id,
  number,
  version,
  state,
}: {
  id: string;
  number: number;
  version: number;
  state: 'draft' | 'closed' | 'published';
}) {
  const t = useTranslations('RestoreRevision');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  // 確かめるダイアログで「このバージョンに戻す」を押したときに呼ぶ。終わるまでダイアログが開いたままで、ほかの操作はできない
  async function restore() {
    const move = startMove();
    setError(null);
    // 前の編集画面に残った入力も保存する。待つ間に保存が進めば、確認した番号と異なるので復元は 409 で止まる
    if (!(await settlePendingSaves(id))) {
      setError(t('unsaved'));
      return;
    }
    const result = await safe(
      browserApi.revisions.restore({
        params: { id, number },
        headers: { 'if-match': `"${version}"` },
        body: {},
      }),
    );
    if (result.error !== null) {
      setError(
        isDefinedError(result.error) && result.error.code === 'CONFLICT'
          ? t('changed')
          : errorMessage(result.error, t('failed')),
      );
      return;
    }
    if (move.stands()) router.push(`/notes/${encodeURIComponent(id)}/edit`);
    // 「戻る」で開く変更履歴などを、戻す前のまま出さない
    router.refresh();
  }

  return (
    <div>
      <AlertDialog>
        <AlertDialogTrigger>
          <UndoIcon />
          {t('restore')}
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>{t('title', { number })}</AlertDialogTitle>
          <AlertDialogDescription>{t('guide')}</AlertDialogDescription>
          <p className="m-0">{t('visibility', { state })}</p>
          <div className={actions}>
            <AlertDialogClose>
              <XIcon />
              {t('cancel')}
            </AlertDialogClose>
            <AlertDialogClose value="confirm" action={restore}>
              <UndoIcon />
              {t('restore')}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {error && <Failure className="m-0">{error}</Failure>}
    </div>
  );
}
