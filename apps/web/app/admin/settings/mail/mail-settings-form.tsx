'use client';

import { mailSettings, mailSettingsInput } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { SendIcon } from '../../../../components/ui/icons';
import { Select } from '../../../../components/ui/select';
import {
  browserApi,
  type MailSettings,
  type MailSettingsInput,
  type ManagedMailSettings,
} from '../../../../lib/api';
import { RowItem } from '../../../settings/row-item';
import { hint } from '../../../styles';
import { SettingsField } from '../settings-field';
import { SettingsFrame, SettingsList } from '../settings-frame';
import { TrySettings } from '../try-settings';

const keyOf = (settings: MailSettings) => {
  const { host, port, security, username, fromAddress, fromName } = settings;
  return JSON.stringify([host, port, security, username, fromAddress, fromName]);
};

const securityLabels = {
  tls: 'securityTls',
  starttls: 'securityStarttls',
  opportunistic: 'securityOpportunistic',
} as const satisfies Record<MailSettings['security'], string>;

/** メールの設定のフォーム。環境変数で決めていれば、値とテストメールだけを出す */
export function MailSettingsForm({ initial }: { initial: ManagedMailSettings }) {
  const t = useTranslations('MailSettingsForm');
  const tFrame = useTranslations('SettingsFrame');
  const [hasPassword, setHasPassword] = useState(initial.hasPassword);

  const describe = (settings: MailSettings) => [
    { label: t('host'), value: settings.host || t('empty') },
    { label: t('port'), value: String(settings.port) },
    { label: t('security'), value: t(securityLabels[settings.security]) },
    { label: t('username'), value: settings.username || t('empty') },
    { label: t('fromAddress'), value: settings.fromAddress || t('empty') },
    { label: t('fromName'), value: settings.fromName || t('empty') },
  ];

  if (initial.managedByEnv) {
    return (
      <div className="grid gap-5">
        <SettingsList items={describe(initial)} />
        <p className={`${hint} m-0`}>{tFrame('managedByEnv', { variable: 'SMTP_URL' })}</p>
        <TestMail managedHost={initial.host} />
      </div>
    );
  }

  const read = (data: FormData): { settings: MailSettingsInput } | { error: string } => {
    const text = (name: string) => String(data.get(name) ?? '');
    const { data: settings, error } = mailSettingsInput.safeParse({
      host: text('host'),
      port: Number(text('port')),
      security: text('security'),
      username: text('username'),
      fromAddress: text('fromAddress'),
      fromName: text('fromName'),
      password: text('password') || undefined,
    });
    if (settings) return { settings };
    const field = error.issues[0]?.path[0];
    return {
      error: t(
        field === 'host' || field === 'port' || field === 'fromAddress'
          ? `invalid.${field}`
          : 'invalid.other',
      ),
    };
  };

  return (
    <SettingsFrame<MailSettingsInput, ManagedMailSettings>
      initial={initial}
      update={async (input) => {
        const saved = await browserApi.admin.mailSettings.update(input);
        setHasPassword(saved.hasPassword);
        return saved;
      }}
      keyOf={keyOf}
      read={read}
      describe={describe}
      confirm={t('confirm')}
    >
      <SettingsField
        label={t('host')}
        name="host"
        defaultValue={initial.host}
        placeholder="mail.example.com"
        guide={t('hostGuide')}
      />
      <RowItem label={t('security')}>
        <Select
          name="security"
          defaultValue={initial.security}
          items={mailSettings.shape.security.options.map((value) => ({
            value,
            label: t(securityLabels[value]),
          }))}
        />
      </RowItem>
      <SettingsField
        label={t('port')}
        name="port"
        defaultValue={String(initial.port)}
        inputMode="numeric"
        help={t('portHelp')}
      />
      <SettingsField
        label={t('username')}
        name="username"
        defaultValue={initial.username}
        help={t('usernameHelp')}
      />
      <SettingsField
        label={t('password')}
        name="password"
        type="password"
        help={t(hasPassword ? 'passwordSavedHelp' : 'passwordHelp')}
        guide={hasPassword && t('passwordSaved')}
      />
      <SettingsField
        label={t('fromAddress')}
        name="fromAddress"
        defaultValue={initial.fromAddress}
        inputMode="email"
        placeholder="knowledge@example.com"
      />
      <SettingsField
        label={t('fromName')}
        name="fromName"
        defaultValue={initial.fromName}
        placeholder="Knowledge"
      />
      <TestMail read={read} />
    </SettingsFrame>
  );
}

/** 自分宛てにテストメールを送り、結果を出す */
function TestMail({
  managedHost,
  read,
}: {
  /** 環境変数で決めたサーバーの名前。画面で決めるなら省き、欄に書いたものを使う */
  managedHost?: string;
  /** 欄に書いてある内容。環境変数で決めていれば省く */
  read?: (data: FormData) => { settings: MailSettingsInput } | { error: string };
}) {
  const t = useTranslations('MailSettingsForm');
  return (
    <TrySettings<MailSettingsInput>
      confirm={t('testConfirm')}
      label={t('test')}
      help={read && t('testHelp')}
      unavailable={t('testFailed')}
      read={read}
      run={async (sending) => {
        const { to, failure } = await browserApi.admin.mailSettings.test(sending);
        // 待つ間や結果が出たあとに欄を書き換えても、どのサーバーで試した結果か分かるように、名前も出す
        const host = sending.settings?.host ?? managedHost ?? '';
        if (failure === null) return { succeeded: t('testSent', { host, to }) };
        return {
          failed: [
            t(`failure.${failure.reason}`, { host }),
            failure.response && t('response', { response: failure.response }),
          ]
            .filter(Boolean)
            .join(' '),
        };
      }}
    >
      {(pending) => (
        <>
          <SendIcon />
          {t(pending ? 'testing' : 'test')}
        </>
      )}
    </TrySettings>
  );
}
