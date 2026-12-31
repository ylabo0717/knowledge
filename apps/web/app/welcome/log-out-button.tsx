'use client';

import { useTranslations } from 'next-intl';
import { Button } from '../../components/ui/button';
import { LogOutIcon } from '../../components/ui/icons';
import { CornerAlert } from '../corner-alert';
import { useLogout } from '../use-logout';

/** 初回の画面のログアウト。この画面はヘッダーのメニューを隠すので、違うアカウントでログインした人がここで抜けられるようにする */
export function LogOutButton() {
  const t = useTranslations('AccountMenu');
  const logout = useLogout();
  return (
    <>
      <Button
        tone="ghost"
        size="small"
        data-agent-hidden=""
        disabled={logout.pending}
        onClick={() => void logout.run()}
      >
        <LogOutIcon />
        {t('logOut')}
      </Button>
      {logout.error !== null && (
        <CornerAlert onDismiss={logout.dismiss}>{logout.error}</CornerAlert>
      )}
    </>
  );
}
