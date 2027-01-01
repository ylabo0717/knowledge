'use client';

import { TOKEN_NAME_MAX_LENGTH } from '@knowledge/contract';
import { safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../../../components/ui/button';
import { labeledRow } from '../../../components/ui/field';
import { KeyIcon } from '../../../components/ui/icons';
import { Input } from '../../../components/ui/input';
import { Radio, RadioGroup } from '../../../components/ui/radio';
import { Select } from '../../../components/ui/select';
import { browserApi } from '../../../lib/api';
import { useApiErrorText } from '../../../lib/api-error-message';
import { focusStays } from '../../../lib/focus-stays';
import { newestRead } from '../../../lib/newest-read';
import { issueErrorText, PERMISSIONS } from '../../../lib/token-display';
import { whileVisible } from '../../../lib/visible-time';
import { writtenIn } from '../../../lib/written-in';
import { ClientForm } from '../../client-form';
import { Failure } from '../../failure-message';
import { hint, notice } from '../../styles';
import { RowContent, RowItem } from '../row-item';
import { CopyRow } from './copy-button';
import { McpGuide } from './mcp-guide';

/** 発行したトークン。秘密の値は発行の応答でしか受け取れず、この画面を離れると二度と出せない */
interface Issued {
  id: string;
  name: string;
  secret: string;
}

/** 有効期限の選択肢。値は日数（none は無期限） */
const EXPIRIES = [30, 90, 365, 'none'] as const;

/** つながったかを調べ直す間隔。つないだ本人が、この画面に戻って待つ長さに収める */
const CONNECTION_CHECK_MS = 5_000;

/** 発行したトークンが初めて使われたら、読み直さなくても知らせる。タブが見えている間だけ調べ、つながったらやめる */
function TokenConnection({ tokenId }: { tokenId: string }) {
  const t = useTranslations('IssueToken');
  const router = useRouter();
  const [state, setState] = useState<'waiting' | 'connected' | 'revoked'>('waiting');
  useEffect(() => {
    if (state !== 'waiting') return;
    return whileVisible(
      document,
      CONNECTION_CHECK_MS,
      newestRead(
        () => browserApi.me.tokens.list(),
        ({ tokens }) => {
          const token = tokens.find(({ id }) => id === tokenId);
          // 失効させたトークンは一覧から消え、もうつながらない
          if (token === undefined) return setState('revoked');
          if (token.lastUsedAt === null) return;
          setState('connected');
          // 下の一覧の「最終利用」も新しくする
          router.refresh();
        },
        () => {},
      ),
    );
  }, [state, tokenId, router]);
  if (state === 'revoked') return null;
  const connected = state === 'connected';
  return (
    <p role="status" className={connected ? 'mt-3 mb-0 font-bold' : `mt-3 mb-0 ${hint}`}>
      {connected ? t('connected') : t('connecting')}
    </p>
  );
}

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
          <div className={notice}>
            {/* つながった知らせは、この中に入れない。入れると、値まで読み上げ直される */}
            <div ref={issuedNotice} role="status" tabIndex={-1}>
              <p className="mt-0 mb-2">{t('issued', { name: issued.name })}</p>
              <p className="mt-0 mb-2 wrap-anywhere">{t('recordId', { id: issued.id })}</p>
              <CopyRow value={issued.secret} />
            </div>
            <TokenConnection key={issued.id} tokenId={issued.id} />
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
          <RowItem label={t('name')}>
            <Input
              ref={nameInput}
              name="name"
              required
              maxLength={TOKEN_NAME_MAX_LENGTH}
              placeholder={t('nameExample')}
            />
          </RowItem>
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
          <RowItem label={t('expiration')}>
            <Select
              name="expiry"
              defaultValue="90"
              items={EXPIRIES.map((days) => ({
                value: String(days),
                label: days === 'none' ? t('never') : t('days', { days }),
              }))}
            />
          </RowItem>
          <RowContent>
            {error && <Failure className="m-0">{error}</Failure>}
            <div>
              <Button type="submit" tone="primary" disabled={pending || issued !== null}>
                <KeyIcon />
                {t('submit')}
              </Button>
            </div>
          </RowContent>
        </ClientForm>
      </section>
      <McpGuide secret={issued?.secret ?? null} />
    </>
  );
}
