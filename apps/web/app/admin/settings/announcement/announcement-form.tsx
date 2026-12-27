'use client';

import { ANNOUNCEMENT_MAX_LENGTH, announcementSettingsInput } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { Field, FieldLabel } from '../../../../components/ui/field';
import { Input } from '../../../../components/ui/input';
import { Textarea } from '../../../../components/ui/textarea';
import { siteAnnouncement } from '../../../../lib/announcement';
import { type AnnouncementSettings, browserApi } from '../../../../lib/api';
import { UnsavedMark } from '../../../../lib/unsaved-mark';
import { useAnnouncementExpired } from '../../../../lib/use-announcement-expired';
import { useConfirmLeave } from '../../../../lib/use-confirm-leave';
import { hint } from '../../../styles';
import { SettingsFrame } from '../settings-frame';

// datetime-local に渡す日時は、管理者の端末の時間帯によらず日本時間にそろえる
function japanTime(utc?: string) {
  return utc ? new Date(Date.parse(utc) + 9 * 60 * 60_000).toISOString().slice(0, 16) : '';
}

/** 全員へのお知らせのフォーム */
export function AnnouncementForm({ initial }: { initial: AnnouncementSettings }) {
  const t = useTranslations('AnnouncementForm');
  const guide = useId();
  const [written, setWritten] = useState(initial.message);
  const endGuide = useId();
  const [savedSettings, setSavedSettings] = useState(initial);
  const [end, setEnd] = useState(japanTime(initial.expiresAt));
  const endField = useRef<HTMLInputElement>(null);
  const expired = useAnnouncementExpired(savedSettings.expiresAt);
  const changed =
    written.trim() !== savedSettings.message || end !== japanTime(savedSettings.expiresAt);
  useConfirmLeave(() => (changed ? t('leave') : null));
  return (
    <SettingsFrame<AnnouncementSettings, AnnouncementSettings>
      initial={initial}
      onConflict={setSavedSettings}
      update={async (input) => {
        const sentEnd = endField.current?.value;
        const saved = await browserApi.admin.announcement.update(input);
        // 保存した人にも、全員に見えるとおりにすぐ見せる
        setSavedSettings(saved);
        if (!saved.message) setEnd((value) => (value === sentEnd ? '' : value));
        siteAnnouncement.reread();
        return saved;
      }}
      keyOf={({ message, expiresAt }) => JSON.stringify([message, expiresAt])}
      read={(data) => {
        const message = String(data.get('message') ?? '').trim();
        const local = data.get('expiresAt');
        const result = announcementSettingsInput.safeParse({
          message,
          ...(message && local ? { expiresAt: `${local}:00+09:00` } : {}),
        });
        if (!result.success)
          return {
            error: result.error.issues.some((issue) => issue.path[0] === 'expiresAt')
              ? t('invalidEnd')
              : t('tooLong', { max: ANNOUNCEMENT_MAX_LENGTH }),
          };
        const { expiresAt } = result.data;
        return {
          settings: expiresAt
            ? { ...result.data, expiresAt: new Date(expiresAt).toISOString() }
            : result.data,
        };
      }}
      describe={({ message, expiresAt }) => [
        { label: t('message'), value: message || t('empty') },
        { label: t('end'), value: japanTime(expiresAt).replace('T', ' ') || t('empty') },
      ]}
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
      <Field>
        <FieldLabel>{t('end')}</FieldLabel>
        <Input
          ref={endField}
          name="expiresAt"
          type="datetime-local"
          className="min-w-0 max-w-full"
          max="9999-12-31T23:59"
          value={end}
          onValueChange={setEnd}
          aria-describedby={endGuide}
        />
      </Field>
      <p id={endGuide} className={`${hint} m-0`}>
        {t('endGuide')}
      </p>
      {expired && (
        <p role="status" className="m-0">
          {t('expired')}
        </p>
      )}
    </SettingsFrame>
  );
}
