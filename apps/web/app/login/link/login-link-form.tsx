'use client';

import { safe } from '@orpc/client';
import { type Locale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { LogInIcon } from '../../../components/ui/icons';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { enterApp } from '../../../lib/enter-app';
import { form } from '../../styles';

/**
 * リンクの # の後ろの秘密の値でログインする。リンクは 1 回しか使えないので、開いただけでは使わず、押してもらう。
 * chosen はこの端末で選んだ言語（login-form.tsx と同じ）
 */
export function LoginLinkForm({ chosen }: { chosen: Locale | undefined }) {
  const t = useTranslations('LoginLinkForm');
  const errorMessage = useApiErrorMessage();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function login() {
    if (pending) return;
    setPending(true);
    setError(null);
    const token = window.location.hash.slice(1);
    const result = await safe(browserApi.auth.loginWithLink({ token, locale: chosen }));
    if (result.error === null) return enterApp(result.data, '/');
    setPending(false);
    setError(errorMessage(result.error, t('failed')));
  }

  return (
    <div className={form}>
      <p>{t('description')}</p>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div>
        <Button tone="primary" disabled={pending} onClick={() => void login()}>
          <LogInIcon />
          {t('submit')}
        </Button>
      </div>
    </div>
  );
}
