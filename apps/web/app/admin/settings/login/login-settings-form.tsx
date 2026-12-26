'use client';

import { emailDomainInput, LOGIN_EMAIL_DOMAINS_MAX } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { Field, FieldLabel } from '../../../../components/ui/field';
import { Select } from '../../../../components/ui/select';
import { Textarea } from '../../../../components/ui/textarea';
import { browserApi, type LoginSettings, type ManagedLoginSettings } from '../../../../lib/api';
import { hint } from '../../../styles';
import { SettingsFrame } from '../settings-frame';

const keyOf = ({ emailDomains, requireApproval }: LoginSettings) =>
  JSON.stringify([emailDomains, requireApproval]);

/** ログインの設定のフォーム。環境変数で決めた項目は、値だけを見せて変えさせない */
export function LoginSettingsForm({ initial }: { initial: ManagedLoginSettings }) {
  const t = useTranslations('LoginSettingsForm');
  const domainsHint = useId();
  const managed = (key: ManagedLoginSettings['managedByEnv'][number]) =>
    initial.managedByEnv.includes(key);
  const approvalText = (required: boolean) => t(required ? 'approvalRequired' : 'approvalSkipped');

  const read = (data: FormData): { settings: LoginSettings } | { error: string } => {
    const domains = managed('emailDomains')
      ? { domains: initial.emailDomains }
      : domainsFromText(String(data.get('emailDomains') ?? ''));
    if ('invalid' in domains) return { error: t('invalidDomain', { domain: domains.invalid }) };
    if (domains.domains.length > LOGIN_EMAIL_DOMAINS_MAX) {
      return { error: t('tooManyDomains', { max: LOGIN_EMAIL_DOMAINS_MAX }) };
    }
    return {
      settings: {
        emailDomains: domains.domains,
        requireApproval: managed('requireApproval')
          ? initial.requireApproval
          : data.get('requireApproval') === 'true',
      },
    };
  };

  const fields = (
    <>
      {managed('emailDomains') ? (
        <ManagedByEnv
          label={t('domains')}
          value={initial.emailDomains.join('\n')}
          variable="LOGIN_EMAIL_DOMAINS"
        />
      ) : (
        <>
          <Field>
            <FieldLabel>{t('domains')}</FieldLabel>
            <Textarea
              name="emailDomains"
              rows={4}
              defaultValue={initial.emailDomains.join('\n')}
              aria-describedby={domainsHint}
              placeholder="example.com"
            />
          </Field>
          <p id={domainsHint} className={`${hint} m-0`}>
            {t('domainsGuide')}
          </p>
        </>
      )}
      {managed('requireApproval') ? (
        <ManagedByEnv
          label={t('approval')}
          value={approvalText(initial.requireApproval)}
          variable="LOGIN_REQUIRE_APPROVAL"
        />
      ) : (
        <>
          <Field>
            <FieldLabel>{t('approval')}</FieldLabel>
            <Select
              name="requireApproval"
              defaultValue={String(initial.requireApproval)}
              items={[false, true].map((value) => ({
                value: String(value),
                label: approvalText(value),
              }))}
            />
          </Field>
          <p className={`${hint} m-0`}>{t('approvalGuide')}</p>
        </>
      )}
    </>
  );

  // すべて環境変数で決めていれば、保存するものがない
  if (managed('emailDomains') && managed('requireApproval')) {
    return <div className="grid gap-4">{fields}</div>;
  }
  return (
    <SettingsFrame<LoginSettings, ManagedLoginSettings>
      initial={initial}
      update={browserApi.admin.loginSettings.update}
      keyOf={keyOf}
      read={read}
      describe={(latest) => [
        { label: t('domains'), value: latest.emailDomains.join('\n') || t('noDomains') },
        { label: t('approval'), value: approvalText(latest.requireApproval) },
      ]}
      confirm={t('confirm')}
    >
      {fields}
    </SettingsFrame>
  );
}

/** 環境変数で決めた項目 */
function ManagedByEnv({
  label,
  value,
  variable,
}: {
  label: string;
  value: string;
  variable: string;
}) {
  const t = useTranslations('SettingsFrame');
  return (
    <div>
      <p className="m-0">{label}</p>
      <p className="wrap-anywhere mt-1 mb-0 whitespace-pre-wrap font-semibold">{value}</p>
      <p className={`${hint} mt-1 mb-0`}>{t('managedByEnv', { variable })}</p>
    </div>
  );
}

/** 欄の文字をドメインの並びにする。改行・空白・カンマで区切り、重なりは除く。形は契約で確かめる */
function domainsFromText(text: string): { domains: string[] } | { invalid: string } {
  const domains = new Set<string>();
  for (const written of text.split(/[\s,、]+/).filter((part) => part !== '')) {
    const { data } = emailDomainInput.safeParse(written);
    if (data === undefined) return { invalid: written };
    domains.add(data);
  }
  return { domains: [...domains] };
}
