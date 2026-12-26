'use client';

import { useTranslations } from 'next-intl';
import { BanIcon, UndoIcon } from '../../components/ui/icons';
import type { AdminUser } from '../../lib/api';
import { browserApi } from '../../lib/api';
import { ConfirmChange } from './confirm-change';

/** 一覧の行の、無効化と再有効化。承認待ちの人を無効にするのは却下と呼ぶ。どれもダイアログで確かめてから変える */
export function DisableButton({ user, headingId }: { user: AdminUser; headingId: string }) {
  const t = useTranslations('DisableUser');
  const kind = user.disabled ? 'enable' : user.pending ? 'reject' : 'disable';
  const target = { displayName: user.displayName, handle: user.handle };

  return (
    <ConfirmChange
      user={user}
      headingId={headingId}
      icon={user.disabled ? UndoIcon : BanIcon}
      danger={!user.disabled}
      text={{
        change: t(`${kind}.change`),
        label: t(`${kind}.label`, target),
        title: t(`${kind}.title`, target),
        description: t(`${kind}.description`),
        confirm: t(`${kind}.confirm`, target),
        cancel: t('cancel'),
        failed: t(`${kind}.failed`),
      }}
      change={() => browserApi.admin.users[kind]({ id: user.id })}
    />
  );
}
