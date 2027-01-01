'use client';

import {
  emailDomainInput,
  LOGIN_EMAIL_DOMAINS_MAX,
  LOGIN_EMAIL_GUIDE_MAX_LENGTH,
  loginSettingsInput,
} from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { labeledRow } from '../../../../components/ui/field';
import { Select } from '../../../../components/ui/select';
import { Textarea } from '../../../../components/ui/textarea';
import { browserApi, type LoginSettings, type ManagedLoginSettings } from '../../../../lib/api';
import { RowItem } from '../../../settings/row-item';
import { hint } from '../../../styles';
import { SettingsFrame } from '../settings-frame';

const keyOf = ({ emailDomains, requireApproval, emailGuide }: LoginSettings) =>
  JSON.stringify([emailDomains, requireApproval, emailGuide]);

/** ログインの設定のフォーム。環境変数で決めた項目は、値だけを見せて変えさせない */
export function LoginSettingsForm({ initial }: { initial: ManagedLoginSettings }) {
  const t = useTranslations('LoginSettingsForm');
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
    const guide = loginSettingsInput.shape.emailGuide.safeParse(data.get('emailGuide'));
    if (!guide.success) return { error: t('guideTooLong', { max: LOGIN_EMAIL_GUIDE_MAX_LENGTH }) };
    return {
      settings: {
        emailDomains: domains.domains,
        requireApproval: managed('requireApproval')
          ? initial.requireApproval
          : data.get('requireApproval') === 'true',
        emailGuide: guide.data,
      },
    };
  };

  return (
    <SettingsFrame<LoginSettings, ManagedLoginSettings>
      initial={initial}
      update={browserApi.admin.loginSettings.update}
      keyOf={keyOf}
      read={read}
      describe={(latest) => [
        { label: t('domains'), value: latest.emailDomains.join('\n') || t('noDomains') },
        { label: t('approval'), value: approvalText(latest.requireApproval) },
        { label: t('guide'), value: latest.emailGuide || t('noGuide') },
      ]}
      confirm={t('confirm')}
    >
      {managed('emailDomains') ? (
        <ManagedByEnv
          label={t('domains')}
          value={initial.emailDomains.join('\n')}
          variable="LOGIN_EMAIL_DOMAINS"
        />
      ) : (
        <RowItem label={t('domains')} help={t('domainsHelp')} guide={t('domainsGuide')}>
          <Textarea
            name="emailDomains"
            rows={4}
            defaultValue={initial.emailDomains.join('\n')}
            placeholder="example.com"
          />
        </RowItem>
      )}
      {managed('requireApproval') ? (
        <ManagedByEnv
          label={t('approval')}
          value={approvalText(initial.requireApproval)}
          variable="LOGIN_REQUIRE_APPROVAL"
        />
      ) : (
        <RowItem label={t('approval')} help={t('approvalHelp')}>
          <Select
            name="requireApproval"
            defaultValue={String(initial.requireApproval)}
            items={[false, true].map((value) => ({
              value: String(value),
              label: approvalText(value),
            }))}
          />
        </RowItem>
      )}
      <RowItem
        label={t('guide')}
        help={t('guideHelp')}
        guide={t('guideGuide', { max: LOGIN_EMAIL_GUIDE_MAX_LENGTH })}
      >
        <Textarea
          name="emailGuide"
          rows={3}
          defaultValue={initial.emailGuide}
          placeholder={t('guideExample')}
        />
      </RowItem>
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
    <div className={labeledRow}>
      <p className="m-0 font-bold">{label}</p>
      <div>
        <p className="wrap-anywhere m-0 whitespace-pre-wrap">{value}</p>
        <p className={`${hint} mt-1 mb-0`}>{t('managedByEnv', { variable })}</p>
      </div>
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
