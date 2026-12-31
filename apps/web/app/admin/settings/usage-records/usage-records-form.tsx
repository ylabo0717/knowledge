'use client';

import { USAGE_RETENTION_DAYS } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { Select } from '../../../../components/ui/select';
import { browserApi, type UsageRecordSettings } from '../../../../lib/api';
import { SettingsItem } from '../settings-field';
import { SettingsFrame } from '../settings-frame';

/** 利用の記録の残し方のフォーム */
export function UsageRecordsForm({ initial }: { initial: UsageRecordSettings }) {
  const t = useTranslations('UsageRecordsForm');
  const wordsText = (keep: boolean) => t(keep ? 'wordsKept' : 'wordsNotKept');
  const periodText = (days: UsageRecordSettings['retentionDays']) =>
    days === null ? t('unlimited') : t(`periods.${days}`);
  return (
    <SettingsFrame<UsageRecordSettings, UsageRecordSettings>
      initial={initial}
      update={browserApi.admin.usageRecords.update}
      keyOf={({ keepSearchWords, retentionDays }) =>
        JSON.stringify([keepSearchWords, retentionDays])
      }
      read={(data) => ({
        settings: {
          keepSearchWords: data.get('keepSearchWords') === 'true',
          retentionDays:
            USAGE_RETENTION_DAYS.find((days) => String(days) === data.get('retentionDays')) ?? null,
        },
      })}
      describe={(latest) => [
        { label: t('words'), value: wordsText(latest.keepSearchWords) },
        { label: t('period'), value: periodText(latest.retentionDays) },
      ]}
      confirm={t('confirm')}
    >
      <SettingsItem label={t('words')} help={t('wordsHelp')} guide={t('wordsGuide')}>
        <Select
          name="keepSearchWords"
          defaultValue={String(initial.keepSearchWords)}
          items={[true, false].map((keep) => ({ value: String(keep), label: wordsText(keep) }))}
        />
      </SettingsItem>
      <SettingsItem label={t('period')} help={t('periodHelp')} guide={t('periodGuide')}>
        <Select
          name="retentionDays"
          defaultValue={String(initial.retentionDays)}
          items={[null, ...USAGE_RETENTION_DAYS].map((days) => ({
            value: String(days),
            label: periodText(days),
          }))}
        />
      </SettingsItem>
    </SettingsFrame>
  );
}
