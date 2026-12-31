'use client';

import { TOKEN_NAME_MAX_LENGTH } from '@knowledge/contract';
import { safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type FormEvent, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../../../components/ui/button';
import { FieldLabel, labeledRow, RowField } from '../../../components/ui/field';
import { KeyIcon } from '../../../components/ui/icons';
import { Input } from '../../../components/ui/input';
import { Radio, RadioGroup } from '../../../components/ui/radio';
import { Select } from '../../../components/ui/select';
import { browserApi } from '../../../lib/api';
import { useApiErrorText } from '../../../lib/api-error-message';
import { focusStays } from '../../../lib/focus-stays';
import { issueErrorText, PERMISSIONS } from '../../../lib/token-display';
import { writtenIn } from '../../../lib/written-in';
import { ClientForm } from '../../client-form';
import { Failure } from '../../failure-message';
import { copyValue, hint, notice } from '../../styles';
import { CopyButton } from './copy-button';
import { McpGuide } from './mcp-guide';

/** 発行したトークン。秘密の値は発行の応答でしか受け取れず、この画面を離れると二度と出せない */
interface Issued {
  id: string;
  name: string;
  secret: string;
}

/** 有効期限の選択肢。値は日数（none は無期限） */
const EXPIRIES = [30, 90, 365, 'none'] as const;

/** 新しいトークンを発行するフォームと、発行したトークンでのつなぎ方。発行した値を入れたつなぎ方を出すので、状態を分けない */
export function IssueToken({ admin }: { admin: boolean }) {
  const t = useTranslations('IssueToken');
  const errorText = useApiErrorText();
  const tPermission = useTranslations('TokenPermission');
  const router = useRouter();
  const [issued, setIssued] = useState<Issued | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const issuedNotice = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const permissionId = useId();
  const permissions = PERMISSIONS.filter((permission) => admin || !permission.admin);

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || issued) return;
    const formElement = event.currentTarget;
    const sent = writtenIn(formElement);
    const stays = focusStays();
    const form = new FormData(formElement);
    const expiry = String(form.get('expiry'));
    setPending(true);
    setError(null);
    const result = await safe(
      browserApi.me.tokens.create({
        name: String(form.get('name')),
        scopes: permissions.find(({ value }) => value === form.get('permission'))?.scopes ?? [],
        expiresInDays: expiry === 'none' ? null : Number(expiry),
      }),
    );
    setPending(false);
    if (result.error !== null) {
      setError(issueErrorText(result.error, t, errorText));
      return;
    }
    const { id, name, secret } = result.data;
    flushSync(() => setIssued({ id, name, secret }));
    // 応答を待つ間に次のトークンを書き始めていれば、消さず、フォーカスも動かさない
    if (writtenIn(formElement) === sent) {
      formElement.reset();
      // 次に写す値の欄へ移す
      if (stays()) issuedNotice.current?.focus();
    }
    // 発行したトークンを一覧に出す
    router.refresh();
  }

  return (
    <>
      <section aria-labelledby="issue-token">
        <h2 id="issue-token">{t('title')}</h2>
        <p>{t('guide')}</p>
        {issued && (
          <div ref={issuedNotice} role="status" tabIndex={-1} className={notice}>
            <p className="mt-0 mb-2">{t('issued', { name: issued.name })}</p>
            <p className="mt-0 mb-2 wrap-anywhere">{t('recordId', { id: issued.id })}</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className={copyValue}>{issued.secret}</code>
              <CopyButton key={issued.secret} value={issued.secret} />
            </div>
            <Button
              type="button"
              className="mt-3"
              onClick={() => {
                setIssued(null);
                router.refresh();
                nameInput.current?.focus();
              }}
            >
              {t('finish')}
            </Button>
          </div>
        )}
        <ClientForm className="grid grid-cols-1 gap-5" onSubmit={issue}>
          <RowField>
            <FieldLabel className="font-bold">{t('name')}</FieldLabel>
            <Input
              ref={nameInput}
              name="name"
              required
              maxLength={TOKEN_NAME_MAX_LENGTH}
              placeholder={t('nameExample')}
            />
          </RowField>
          <div className={labeledRow}>
            <span id={permissionId} className="font-bold">
              {t('permission')}
            </span>
            <div className="grid min-w-0 grid-cols-1 gap-2">
              <RadioGroup
                aria-labelledby={permissionId}
                name="permission"
                defaultValue="read"
                className="grid gap-2"
              >
                {permissions.map(({ value }) => (
                  <Radio key={value} value={value} className="flex items-center gap-2">
                    {tPermission(`full.${value}`)}
                  </Radio>
                ))}
              </RadioGroup>
              {admin && <p className={`m-0 ${hint}`}>{t('usageGuide')}</p>}
            </div>
          </div>
          <RowField>
            <FieldLabel className="font-bold">{t('expiration')}</FieldLabel>
            <Select
              name="expiry"
              defaultValue="90"
              items={EXPIRIES.map((days) => ({
                value: String(days),
                label: days === 'none' ? t('never') : t('days', { days }),
              }))}
            />
          </RowField>
          <div className={labeledRow}>
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:col-start-2">
              {error && <Failure className="m-0">{error}</Failure>}
              <div>
                <Button type="submit" tone="primary" disabled={pending || issued !== null}>
                  <KeyIcon />
                  {t('submit')}
                </Button>
              </div>
            </div>
          </div>
        </ClientForm>
      </section>
      <McpGuide secret={issued?.secret ?? null} />
    </>
  );
}
