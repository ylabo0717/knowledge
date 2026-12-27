'use client';

import { WEBHOOK_URL_MAX_LENGTH } from '@knowledge/contract';
import { safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Field, FieldLabel } from '../../../components/ui/field';
import { PlusIcon } from '../../../components/ui/icons';
import { Input } from '../../../components/ui/input';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { requestFailure } from '../../../lib/request-failure';
import { writtenIn } from '../../../lib/written-in';
import { ClientForm } from '../../client-form';
import { Failure } from '../../failure-message';
import { form } from '../../styles';
import { useShowSecret } from './secret-notices';
import { useRefreshAfterSend } from './use-refresh-after-send';

/** 送り先を足すフォーム */
export function AddWebhook() {
  const t = useTranslations('AddWebhook');
  const errorMessage = useApiErrorMessage();
  const refresh = useRefreshAfterSend();
  const showSecret = useShowSecret();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const sent = writtenIn(formElement);
    const url = String(new FormData(formElement).get('url'));
    setPending(true);
    setError(null);
    const result = await safe(browserApi.admin.webhooks.create({ url }));
    setPending(false);
    if (result.error !== null) {
      // 再読み込みさせると、前に足した送り先の署名の値がコピーする前に消えることがあるので、別のタブで確かめてもらう
      const reason = errorMessage(result.error, t('failed'));
      setError(requestFailure(result.error, t('unsettled'), () => reason).message);
      return;
    }
    const { webhook, secret } = result.data;
    showSecret(webhook.id, { secret, message: t('added', { url: webhook.url }) });
    // 応答を待つ間に次の送り先を書き始めていれば、消さない
    if (writtenIn(formElement) === sent) formElement.reset();
    // 足した送り先を一覧に出す
    refresh();
  }

  return (
    <ClientForm className={form} onSubmit={add}>
      <Field>
        <FieldLabel>{t('url')}</FieldLabel>
        <Input
          type="url"
          name="url"
          required
          maxLength={WEBHOOK_URL_MAX_LENGTH}
          placeholder={t('urlExample')}
        />
      </Field>
      {error && <Failure className="m-0">{error}</Failure>}
      <div>
        <Button type="submit" tone="primary" disabled={pending} data-agent-confirm={t('confirm')}>
          <PlusIcon />
          {t('add')}
        </Button>
      </div>
    </ClientForm>
  );
}
