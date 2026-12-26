'use client';

import { USAGE_RETENTION_DAYS } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { Field, FieldLabel } from '../../../../components/ui/field';
import { Select } from '../../../../components/ui/select';
import { browserApi, type UsageRecordSettings } from '../../../../lib/api';
import { hint } from '../../../styles';
import { SettingsFrame } from '../settings-frame';

/** 利用の記録の残し方のフォーム */
export function UsageRecordsForm({ initial }: { initial: UsageRecordSettings }) {
  const t = useTranslations('UsageRecordsForm');
  const wordsGuide = useId();
  const periodGuide = useId();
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
      <Field>
        <FieldLabel>{t('words')}</FieldLabel>
        <Select
          name="keepSearchWords"
          defaultValue={String(initial.keepSearchWords)}
          items={[true, false].map((keep) => ({ value: String(keep), label: wordsText(keep) }))}
          aria-describedby={wordsGuide}
        />
      </Field>
      <p id={wordsGuide} className={`${hint} m-0`}>
        {t('wordsGuide')}
      </p>
      <Field>
        <FieldLabel>{t('period')}</FieldLabel>
        <Select
          name="retentionDays"
          defaultValue={String(initial.retentionDays)}
          items={[null, ...USAGE_RETENTION_DAYS].map((days) => ({
            value: String(days),
            label: periodText(days),
          }))}
          aria-describedby={periodGuide}
        />
      </Field>
      <p id={periodGuide} className={`${hint} m-0`}>
        {t('periodGuide')}
      </p>
    </SettingsFrame>
  );
}
