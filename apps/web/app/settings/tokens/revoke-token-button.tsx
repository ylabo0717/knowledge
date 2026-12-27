'use client';

import { isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../../components/ui/alert-dialog';
import { BanIcon, XIcon } from '../../../components/ui/icons';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { useFocusWhenGone } from '../../../lib/use-focus-when-gone';
import { RowFailure } from '../../failure-message';
import { actions } from '../../styles';

/**
 * 一覧の行の「失効」。元に戻せないので、ダイアログで確かめてから失効させる。
 * 失効させると行ごと消えるので、消える前にフォーカスを一覧の見出し（headingId）へ移す
 */
export function RevokeTokenButton({
  tokenId,
  name,
  headingId,
  children,
}: {
  tokenId: string;
  name: string;
  headingId: string;
  children: ReactNode;
}) {
  const t = useTranslations('RevokeToken');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  const gone = useFocusWhenGone(headingId);

  // 確かめるダイアログで「失効させる」を押したときに呼ぶ。終わるまでダイアログが開いたままで、ほかの操作はできない
  async function revoke() {
    setError(null);
    const result = await safe(browserApi.me.tokens.revoke({ tokenId }));
    // ほかの画面で先に失効させていても、一覧を読み直せば消える
    const missing = isDefinedError(result.error) && result.error.code === 'TOKEN_NOT_FOUND';
    if (result.error !== null && !missing) {
      setError(errorMessage(result.error, t('failed')));
      return;
    }
    gone();
    router.refresh();
  }

  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger tone="danger" aria-label={t('revokeToken', { name, id: tokenId })}>
          <BanIcon />
          {t('revoke')}
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>{t('confirmTitle', { name, id: tokenId })}</AlertDialogTitle>
          <AlertDialogDescription>
            {children}
            {t('guide')}
          </AlertDialogDescription>
          <div className={actions}>
            <AlertDialogClose>
              <XIcon />
              {t('cancel')}
            </AlertDialogClose>
            <AlertDialogClose value="confirm" tone="danger" action={revoke}>
              <BanIcon />
              {t('confirm')}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {error && <RowFailure>{error}</RowFailure>}
    </>
  );
}
