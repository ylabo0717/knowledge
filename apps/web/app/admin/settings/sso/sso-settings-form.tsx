'use client';

import { ssoSettingsInput } from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { labeledRow } from '../../../../components/ui/field';
import { Select } from '../../../../components/ui/select';
import {
  browserApi,
  type ManagedSsoSettings,
  type SsoSettings,
  type SsoSettingsInput,
} from '../../../../lib/api';
import { ItemName } from '../../../settings/item-name';
import { RowContent, RowItem } from '../../../settings/row-item';
import { CopyButton } from '../../../settings/tokens/copy-button';
import { copyValue, hint, textLink } from '../../../styles';
import { SettingsField } from '../settings-field';
import { SettingsFrame, SettingsList } from '../settings-frame';
import { TrySettings } from '../try-settings';

const keyOf = ({ issuer, clientId, trustEmail }: SsoSettings) =>
  JSON.stringify([issuer, clientId, trustEmail]);

/** SSO の設定のフォーム。環境変数で決めていれば、値と接続の確認だけを出す */
export function SsoSettingsForm({ initial }: { initial: ManagedSsoSettings }) {
  const t = useTranslations('SsoSettingsForm');
  const tFrame = useTranslations('SettingsFrame');
  const [hasSecret, setHasSecret] = useState(initial.hasSecret);
  const trustText = (trust: boolean) => t(trust ? 'trustAll' : 'trustVerified');

  const describe = (settings: SsoSettings) => [
    { label: t('issuer'), value: settings.issuer || t('empty') },
    { label: t('clientId'), value: settings.clientId || t('empty') },
    { label: t('trustEmail'), value: trustText(settings.trustEmail) },
  ];

  const redirect = (
    <div className={labeledRow}>
      <ItemName label={t('redirectUri')} help={t('redirectHelp')}>
        <p className="m-0 font-bold">{t('redirectUri')}</p>
      </ItemName>
      <div className="flex flex-wrap items-center gap-2">
        <code className={copyValue}>{initial.redirectUri}</code>
        <CopyButton value={initial.redirectUri} label={t('copyRedirectUri')} />
      </div>
    </div>
  );

  if (initial.managedByEnv) {
    return (
      <div className="grid gap-5">
        <SettingsList items={describe(initial)} />
        <p className={`${hint} m-0`}>{tFrame('managedByEnv', { variable: 'OIDC_ISSUER' })}</p>
        {redirect}
        <CheckConnection managed={initial} />
      </div>
    );
  }

  const read = (data: FormData): { settings: SsoSettingsInput } | { error: string } => {
    const text = (name: string) => String(data.get(name) ?? '');
    const { data: settings, error } = ssoSettingsInput.safeParse({
      issuer: text('issuer'),
      clientId: text('clientId'),
      clientSecret: text('clientSecret').trim() || undefined,
      trustEmail: text('trustEmail') === 'true',
    });
    if (settings) return { settings };
    const field = error.issues[0]?.path[0];
    return {
      error: t(field === 'issuer' || field === 'clientId' ? `invalid.${field}` : 'invalid.other'),
    };
  };

  return (
    <div className="grid gap-5">
      {redirect}
      <SettingsFrame<SsoSettingsInput, ManagedSsoSettings>
        initial={initial}
        update={async (input) => {
          const saved = await browserApi.admin.ssoSettings.update(input);
          setHasSecret(saved.hasSecret);
          return saved;
        }}
        keyOf={keyOf}
        read={read}
        describe={describe}
        confirm={t('confirm')}
      >
        <SettingsField
          label={t('issuer')}
          name="issuer"
          defaultValue={initial.issuer}
          inputMode="url"
          placeholder="https://idp.example.com"
          guide={t('issuerGuide')}
        />
        <SettingsField label={t('clientId')} name="clientId" defaultValue={initial.clientId} />
        <SettingsField
          label={t('clientSecret')}
          name="clientSecret"
          type="password"
          help={t(hasSecret ? 'secretSavedHelp' : 'secretHelp')}
          guide={hasSecret && t('secretSaved')}
        />
        <RowItem label={t('trustEmail')} help={t('trustHelp')} guide={t('trustGuide')}>
          <Select
            name="trustEmail"
            defaultValue={String(initial.trustEmail)}
            items={[false, true].map((value) => ({
              value: String(value),
              label: trustText(value),
            }))}
          />
        </RowItem>
        <CheckConnection read={read} />
        <RowContent>
          <p className={`${hint} m-0`}>
            {t.rich('saveGuide', {
              a: (label) => (
                <Link href="/admin/settings/login" className={textLink}>
                  {label}
                </Link>
              ),
            })}
          </p>
        </RowContent>
      </SettingsFrame>
    </div>
  );
}

/** ID プロバイダーにつながるかを確かめる */
function CheckConnection({
  managed,
  read,
}: {
  /** 環境変数で決めた設定。画面で決めるなら省き、欄に書いたものを使う */
  managed?: SsoSettings;
  /** 欄に書いてある内容。環境変数で決めていれば省く */
  read?: (data: FormData) => { settings: SsoSettingsInput } | { error: string };
}) {
  const t = useTranslations('SsoSettingsForm');
  return (
    <TrySettings<SsoSettingsInput>
      confirm={t('checkConfirm')}
      label={t('check')}
      help={t('checkHelp')}
      unavailable={t('checkFailed')}
      read={read}
      run={async (sending) => {
        const { failure } = await browserApi.admin.ssoSettings.check(sending);
        // 待つ間や結果が出たあとに欄を書き換えても、何を確かめた結果か分かるように、発行者とクライアント ID も出す
        const { issuer = '', clientId = '' } = sending.settings ?? managed ?? {};
        if (failure === null) return { succeeded: t('checked', { issuer, clientId }) };
        return {
          failed:
            failure.reason === 'issuer_mismatch' && failure.actualIssuer !== null
              ? t('failure.issuer_mismatch_with', { actual: failure.actualIssuer, issuer })
              : t(`failure.${failure.reason}`, { issuer, clientId }),
        };
      }}
    >
      {(pending) => t(pending ? 'checking' : 'check')}
    </TrySettings>
  );
}
