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
 * through は一覧の先頭のノートを公開した日時で、一覧を開いたあとに公開されたノートは未読のまま残す。
 * 既読にすると一覧が空になるので、何も並んでいないとき（through が undefined）も、数と「元に戻す」を出せるように置いておく
 */
export function ReadAllUnread({
  through,
  aiGenerated,
}: {
  through: string | undefined;
  aiGenerated: AiGeneratedFilter | undefined;
}) {
  const t = useTranslations('UnreadNotes');
  const router = useRouter();
  const errorMessage = useApiErrorMessage();
  const [{ sending, result, failed }, show] = useState(nothingSent);
  const [readAll] = useState(() =>
    createReadAll(
      {
        mark: async (batchId, until) =>
          (await browserApi.me.readBatches.create({ batchId, through: until, aiGenerated })).count,
        undo: async (batchId) => {
          await browserApi.me.readBatches.delete({ batchId });
        },
      },
      () => crypto.randomUUID(),
      show,
    ),
  );
  const press = async (action: Promise<boolean>, gone: () => void) => {
    if (!(await action)) return;
    gone();
    unreadChanged();
    router.refresh();
  };
  return (
    <div className="mb-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 empty:mb-0">
      <p role="status" className={`${hint} m-0`}>
        {result?.kind === 'done' && t('done', { count: result.count })}
        {result?.kind === 'undone' && t('undone')}
      </p>
      {result?.kind === 'done' && result.count > 0 && (
        <LeavingButton
          key={result.batchId}
          disabled={sending}
          onPress={(gone) => press(readAll.undo(result.batchId), gone)}
        >
          {t('undo')}
        </LeavingButton>
      )}
      {through !== undefined && (
        <LeavingButton disabled={sending} onPress={(gone) => press(readAll.markAll(through), gone)}>
          {t('readAll')}
        </LeavingButton>
      )}
      {failed && (
        <Failure className="m-0 basis-full text-right">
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
