'use client';

import { ANNOUNCEMENT_MAX_LENGTH, announcementSettingsInput } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { Field, FieldLabel } from '../../../../components/ui/field';
import { Textarea } from '../../../../components/ui/textarea';
import { siteAnnouncement } from '../../../../lib/announcement';
import { type AnnouncementSettings, browserApi } from '../../../../lib/api';
import { UnsavedMark } from '../../../../lib/unsaved-mark';
import { useConfirmLeave } from '../../../../lib/use-confirm-leave';
import { hint } from '../../../styles';
import { SettingsFrame } from '../settings-frame';

/** 全員へのお知らせのフォーム */
export function AnnouncementForm({ initial }: { initial: AnnouncementSettings }) {
  const t = useTranslations('AnnouncementForm');
  const guide = useId();
  const [written, setWritten] = useState(initial.message);
  const [savedMessage, setSavedMessage] = useState(initial.message);
  const changed = written.trim() !== savedMessage;
  useConfirmLeave(() => (changed ? t('leave') : null));
  return (
    <SettingsFrame<AnnouncementSettings, AnnouncementSettings>
      initial={initial}
      update={async (input) => {
        const saved = await browserApi.admin.announcement.update(input);
        // 保存した人にも、全員に見えるとおりにすぐ見せる
        setSavedMessage(saved.message);
        siteAnnouncement.reread();
        return saved;
      }}
      keyOf={({ message }) => message}
      read={(data) => {
        const { data: settings } = announcementSettingsInput.safeParse({
          message: data.get('message'),
        });
        return settings ? { settings } : { error: t('tooLong', { max: ANNOUNCEMENT_MAX_LENGTH }) };
      }}
      describe={({ message }) => [{ label: t('message'), value: message || t('empty') }]}
      confirm={t('confirm')}
    >
      {changed && <UnsavedMark />}
      <Field>
        <FieldLabel>{t('message')}</FieldLabel>
        <Textarea
          name="message"
          rows={5}
          onValueChange={setWritten}
          ref={(field) => {
            if (field) setWritten(field.value);
          }}
          defaultValue={initial.message}
          aria-describedby={guide}
          placeholder={t('example')}
        />
      </Field>
      <p id={guide} className={`${hint} m-0`}>
        {t('messageGuide', { max: ANNOUNCEMENT_MAX_LENGTH })}
      </p>
    </SettingsFrame>
  );
}
