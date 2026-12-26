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
import { Failure } from '../../failure-message';
import { CopyButton } from '../../settings/tokens/copy-button';
import { copyValue, form, notice } from '../../styles';
import { useRefreshAfterSend } from './use-refresh-after-send';

/** 送り先を足すフォーム。署名を確かめる値は足した応答でしか受け取れないので、足したすぐあとにだけ見せる */
export function AddWebhook() {
  const t = useTranslations('AddWebhook');
  const errorMessage = useApiErrorMessage();
  const refresh = useRefreshAfterSend();
  const [added, setAdded] = useState<{ url: string; secret: string } | null>(null);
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
    setAdded({ url: result.data.webhook.url, secret: result.data.secret });
    // 応答を待つ間に次の送り先を書き始めていれば、消さない
    if (writtenIn(formElement) === sent) formElement.reset();
    // 足した送り先を一覧に出す
    refresh();
  }

  return (
    <>
      {added && (
        // 署名を確かめる値は人が受け取る側に設定するもので、AI エージェントの操作の結果には出さない
        <div role="status" className={notice} data-agent-hidden="">
          <p className="mt-0 mb-2 wrap-anywhere">{t('added', { url: added.url })}</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className={copyValue}>{added.secret}</code>
            <CopyButton key={added.secret} value={added.secret} />
          </div>
        </div>
      )}
      <form className={form} onSubmit={add}>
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
      </form>
    </>
  );
}
