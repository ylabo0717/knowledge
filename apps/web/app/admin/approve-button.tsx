'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../components/ui/button';
import { CheckIcon } from '../../components/ui/icons';
import type { AdminUser } from '../../lib/api';
import { browserApi } from '../../lib/api';
import { RowFailure } from '../failure-message';
import { useUserChange } from './use-user-change';

/** 一覧の行の承認。承認待ちの人を有効にし、本人にメールで知らせる。承認した記録は監査ログに残る */
export function ApproveButton({ user, headingId }: { user: AdminUser; headingId: string }) {
  const t = useTranslations('ApproveUser');
  const [pending, setPending] = useState(false);
  const { error, run } = useUserChange(user, headingId);

  async function approve() {
    setPending(true);
    await run(() => browserApi.admin.users.approve({ id: user.id }), t('failed'));
    setPending(false);
  }

  return (
    <>
      <Button
        tone="primary"
        disabled={pending}
        onClick={() => void approve()}
        aria-label={t('label', { displayName: user.displayName, handle: user.handle })}
        data-agent-confirm={t('confirm', { displayName: user.displayName, handle: user.handle })}
      >
        <CheckIcon />
        {t('approve')}
      </Button>
      {error && <RowFailure>{error}</RowFailure>}
    </>
  );
}
