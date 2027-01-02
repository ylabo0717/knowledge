'use client';

import { ANNOUNCEMENT_MAX_LENGTH, announcementSettingsInput } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Input } from '../../../../components/ui/input';
import { Textarea } from '../../../../components/ui/textarea';
import { siteAnnouncement } from '../../../../lib/announcement';
import { type AnnouncementSettings, browserApi } from '../../../../lib/api';
import { localTime, timeAt } from '../../../../lib/site-time';
import { UnsavedMark } from '../../../../lib/unsaved-mark';
import { useAnnouncementExpired } from '../../../../lib/use-announcement-expired';
import { useNoteWords } from '../../../../lib/use-note-words';
import { RowItem } from '../../../settings/row-item';
import { useDraftLeave } from '../settings-draft';
import { SettingsFrame } from '../settings-frame';

/** 全員へのお知らせのフォーム */
export function AnnouncementForm({ initial }: { initial: AnnouncementSettings }) {
  const t = useTranslations('AnnouncementForm');
  const [written, setWritten] = useState(initial.message);
  const [savedSettings, setSavedSettings] = useState(initial);
  const { timeZone, zone } = useNoteWords();
  // datetime-local に渡す日時は、管理者の端末の時間帯によらず全体設定の時間帯にそろえる
  const endText = (iso?: string) => (iso ? localTime(new Date(iso), timeZone) : '');
  const [end, setEnd] = useState(endText(initial.expiresAt));
  const endField = useRef<HTMLInputElement>(null);
  const expired = useAnnouncementExpired(savedSettings.expiresAt);
  const changed =
    written.trim() !== savedSettings.message || end !== endText(savedSettings.expiresAt);
  useDraftLeave(changed, t('leave'));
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
        const local = message && data.get('expiresAt');
        const at = local ? timeAt(String(local), timeZone) : null;
        const result = announcementSettingsInput.safeParse({
          message,
          // 読めない日時は空の文字にし、契約の検査で断らせる
          ...(at && { expiresAt: Number.isNaN(at.getTime()) ? '' : at.toISOString() }),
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
        { label: t('end', { zone }), value: endText(expiresAt).replace('T', ' ') || t('empty') },
      ]}
      confirm={t('confirm')}
    >
      {changed && <UnsavedMark />}
      <RowItem
        label={t('message')}
        help={t('messageHelp')}
        guide={t('messageGuide', { max: ANNOUNCEMENT_MAX_LENGTH })}
      >
        <Textarea
          name="message"
          rows={5}
          onValueChange={setWritten}
          ref={(field) => {
            if (field) setWritten(field.value);
          }}
          defaultValue={initial.message}
          placeholder={t('example')}
        />
      </RowItem>
      <RowItem label={t('end', { zone })} help={t('endHelp')}>
        <Input
          ref={endField}
          name="expiresAt"
          type="datetime-local"
          className="min-w-0 max-w-full"
          max="9999-12-31T23:59"
          value={end}
          onValueChange={setEnd}
        />
      </RowItem>
      {expired && (
        <p role="status" className="m-0">
          {t('expired')}
        </p>
      )}
    </SettingsFrame>
  );
}
