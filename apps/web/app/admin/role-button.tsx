'use client';

import { useTranslations } from 'next-intl';
import { ShieldIcon, ShieldOffIcon } from '../../components/ui/icons';
import type { AdminUser } from '../../lib/api';
import { browserApi } from '../../lib/api';
import { ConfirmChange } from './confirm-change';

/** 一覧の行の役割の変更。管理者にすると非公開のノートまで読めるようになるので、ダイアログで確かめてから変える */
export function RoleButton({ user, headingId }: { user: AdminUser; headingId: string }) {
  const t = useTranslations('ChangeRole');
  const promote = user.role === 'member';
  const kind = promote ? 'promote' : 'demote';
  const target = { displayName: user.displayName, handle: user.handle };

  return (
    <ConfirmChange
      user={user}
      headingId={headingId}
      icon={promote ? ShieldIcon : ShieldOffIcon}
      danger={!promote}
      text={{
        change: t(`${kind}.change`),
        label: t(`${kind}.label`, target),
        title: t(`${kind}.title`, target),
        description: t(`${kind}.description`),
        confirm: t(`${kind}.confirm`, target),
        cancel: t('cancel'),
        failed: t('failed'),
      }}
      change={() =>
        browserApi.admin.users.update({ id: user.id, role: promote ? 'admin' : 'member' })
      }
    />
  );
}
