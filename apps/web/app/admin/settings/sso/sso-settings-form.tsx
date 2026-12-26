'use client';

import { ssoSettingsInput } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { Field, FieldLabel } from '../../../../components/ui/field';
import { CheckIcon } from '../../../../components/ui/icons';
import { Select } from '../../../../components/ui/select';
import {
  browserApi,
  type ManagedSsoSettings,
  type SsoSettings,
  type SsoSettingsInput,
} from '../../../../lib/api';
import { CopyButton } from '../../../settings/tokens/copy-button';
import { copyValue, hint } from '../../../styles';
import { SettingsField } from '../settings-field';
import { SettingsFrame, SettingsList } from '../settings-frame';
import { TrySettings } from '../try-settings';

const keyOf = ({ issuer, clientId, trustEmail }: SsoSettings) =>
  JSON.stringify([issuer, clientId, trustEmail]);

/** SSO の設定のフォーム。環境変数で決めていれば、値と接続の確認だけを出す */
export function SsoSettingsForm({ initial }: { initial: ManagedSsoSettings }) {
  const t = useTranslations('SsoSettingsForm');
  const tFrame = useTranslations('SettingsFrame');
  const trustGuide = useId();
  const [hasSecret, setHasSecret] = useState(initial.hasSecret);
  const trustText = (trust: boolean) => t(trust ? 'trustAll' : 'trustVerified');

  const describe = (settings: SsoSettings) => [
    { label: t('issuer'), value: settings.issuer || t('empty') },
    { label: t('clientId'), value: settings.clientId || t('empty') },
    { label: t('trustEmail'), value: trustText(settings.trustEmail) },
  ];

  const redirect = (
    <div className="grid gap-1">
      <p className="m-0">{t('redirectUri')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className={copyValue}>{initial.redirectUri}</code>
        <CopyButton value={initial.redirectUri} label={t('copyRedirectUri')} />
      </div>
      <p className={`${hint} m-0`}>{t('redirectGuide')}</p>
    </div>
  );

  if (initial.managedByEnv) {
    return (
      <div className="grid gap-4">
        <SettingsList items={describe(initial)} />
        <p className={`${hint} m-0`}>{tFrame('managedByEnv', { variable: 'OIDC_ISSUER' })}</p>
        {redirect}
        <CheckConnection guide={t('checkGuideManaged')} managed={initial} />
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
    <div className="grid gap-4">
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
          guide={t(hasSecret ? 'secretSaved' : 'secretGuide')}
        />
        <Field>
          <FieldLabel>{t('trustEmail')}</FieldLabel>
          <Select
            name="trustEmail"
            defaultValue={String(initial.trustEmail)}
            aria-describedby={trustGuide}
            items={[false, true].map((value) => ({
              value: String(value),
              label: trustText(value),
            }))}
          />
        </Field>
        <p id={trustGuide} className={`${hint} m-0`}>
          {t('trustGuide')}
        </p>
        <CheckConnection guide={t('checkGuide')} read={read} />
      </SettingsFrame>
    </div>
  );
}

/** ID プロバイダーにつながるかを確かめる */
function CheckConnection({
  guide,
  managed,
  read,
}: {
  guide: string;
  /** 環境変数で決めた設定。画面で決めるなら省き、欄に書いたものを使う */
  managed?: SsoSettings;
  /** 欄に書いてある内容。環境変数で決めていれば省く */
  read?: (data: FormData) => { settings: SsoSettingsInput } | { error: string };
}) {
  const t = useTranslations('SsoSettingsForm');
  return (
    <TrySettings<SsoSettingsInput>
      confirm={t('checkConfirm')}
      guide={guide}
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
      {(pending) => (
        <>
          <CheckIcon />
          {t(pending ? 'checking' : 'check')}
        </>
      )}
    </TrySettings>
  );
}
