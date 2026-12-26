'use client';

import { useTranslations } from 'next-intl';
import { LogOutIcon } from '../../components/ui/icons';
import type { AdminUser } from '../../lib/api';
import { browserApi } from '../../lib/api';
import { ConfirmChange } from './confirm-change';

/**
 * 一覧の行の、ログインとトークンの一括の失効。ダイアログで確かめてから行う。行の見た目は変わらないので、済んだことを文で知らせる。
 * 端末をなくすのは自分のこともあるので、自分の行にも置く（済むと、いまの画面もログインが要るようになる）
 */
export function RevokeAccessButton({ user, headingId }: { user: AdminUser; headingId: string }) {
  const t = useTranslations('RevokeAccess');
  const target = { displayName: user.displayName, handle: user.handle };

  return (
    <ConfirmChange
      user={user}
      headingId={headingId}
      icon={LogOutIcon}
      danger
      text={{
        change: t('change'),
        label: t('label', target),
        title: t('title', target),
        description: t('description'),
        confirm: t('confirm', target),
        cancel: t('cancel'),
        failed: t('failed'),
        done: t('done'),
      }}
      change={() => browserApi.admin.users.revokeAccess({ id: user.id })}
    />
  );
}
