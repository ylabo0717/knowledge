'use client';

import type { AiGeneratedFilter } from '@knowledge/contract';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { browserApi } from '../lib/api';
import { useApiErrorMessage } from '../lib/api-error-message';
import { createReadAll, nothingSent } from '../lib/read-all-unread';
import { unreadChanged } from '../lib/read-notes';
import { useFocusWhenGone } from '../lib/use-focus-when-gone';
import { Failure } from './failure-message';
import { hint } from './styles';

/**
 * 「未読」の先頭のページの上に置く、「すべて既読にする」と「元に戻す」。
 * openedAt は一覧を読む直前の日時で、そのあとに公開されたか読めるようになったノートは未読のまま残す。
 * 既読にすると一覧が空になるので、何も並んでいないとき（listed が false）も、数と「元に戻す」を出せるように置いておく
 */
export function ReadAllUnread({
  listed,
  openedAt,
  aiGenerated,
}: {
  listed: boolean;
  openedAt: string;
  aiGenerated: AiGeneratedFilter | undefined;
}) {
  const t = useTranslations('UnreadNotes');
  const router = useRouter();
  const errorMessage = useApiErrorMessage();
  const [{ sending, result, failed, unanswered }, show] = useState(nothingSent);
  const [readAll] = useState(() =>
    createReadAll(
      {
        mark: async (batchId, until) =>
          (await browserApi.me.readBatches.create({ batchId, openedAt: until, aiGenerated })).count,
        undo: (batchId) => browserApi.me.readBatches.delete({ batchId }),
      },
      () => crypto.randomUUID(),
      show,
    ),
  );
  const reread = (done: boolean) => {
    if (!done) return;
    unreadChanged();
    router.refresh();
  };
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 sm:justify-end">
      <p role="status" className={`${hint} m-0`}>
        {result?.kind === 'done' && t('done', { count: result.count })}
        {result?.kind === 'undone' && t('undone')}
      </p>
      {result?.kind === 'done' && result.count > 0 && (
        <LeavingButton
          disabled={sending}
          onPress={(gone) => readAll.undo(result.batchId, gone).then(reread)}
        >
          {t('undo')}
        </LeavingButton>
      )}
      {(listed || unanswered !== null) && (
        <LeavingButton
          disabled={sending}
          onPress={(gone) => readAll.markAll(openedAt, gone).then(reread)}
        >
          {t('readAll')}
        </LeavingButton>
      )}
      {failed && (
        <Failure className="m-0 basis-full sm:text-right">
          {errorMessage(failed.error, t(failed.action === 'mark' ? 'failed' : 'undoFailed'))}
        </Failure>
      )}
    </div>
  );
}

/** 済むと消えるボタン。消えるときにフォーカスが残っていれば、一覧へ移す */
function LeavingButton({
  children,
  disabled,
  onPress,
}: {
  children: string;
  disabled: boolean;
  onPress: (gone: () => void) => void;
}) {
  const gone = useFocusWhenGone('notes-list');
  return (
    <Button size="small" disabled={disabled} onClick={() => onPress(gone)}>
      {children}
    </Button>
  );
}
