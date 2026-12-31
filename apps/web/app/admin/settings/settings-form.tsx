'use client';

import {
  FILE_MAX_MIB_LIMIT,
  IMAGE_MAX_BYTES,
  MIB,
  UPLOAD_QUOTA_GIB_LIMIT,
} from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Input } from '../../../components/ui/input';
import { Select } from '../../../components/ui/select';
import { Textarea } from '../../../components/ui/textarea';
import { browserApi, type SiteSettings } from '../../../lib/api';
import { editorModes } from '../../../lib/editor-mode';
import { paraphrasesFromText, paraphrasesText } from '../../../lib/search-paraphrases';
import { settingsKey } from '../../../lib/settings-saver';
import { textLink } from '../../styles';
import { SettingsItem } from './settings-field';
import { SettingsFrame } from './settings-frame';

/** 全体設定の「全般」のフォーム */
export function SettingsForm({
  initial,
  draft = initial,
  notice,
}: {
  /** 開いたときの全体設定 */
  initial: SiteSettings;
  /** 欄に入れておく値。利用状況から言い換えを足しに来たときは、開いたときの設定と違う */
  draft?: SiteSettings;
  /** 開いたときに出す知らせ */
  notice?: { status?: string; error?: string };
}) {
  const t = useTranslations('GlobalSettingsForm');
  const tParaphrases = useTranslations('SearchParaphrases');
  const tMode = useTranslations('EditorMode');
  const emailAudience = (shared: boolean) => (shared ? t('everyone') : t('privateEmail'));
  return (
    <SettingsFrame<SiteSettings, SiteSettings>
      initial={initial}
      update={browserApi.admin.settings.update}
      keyOf={settingsKey}
      read={(data) => {
        // 言い換えの辞書の形は送る前に契約で確かめ、直す行を伝える
        const paraphrases = paraphrasesFromText(
          String(data.get('searchParaphrases') ?? ''),
          tParaphrases,
        );
        if ('error' in paraphrases) return paraphrases;
        return {
          settings: {
            defaultEditorMode: data.get('defaultEditorMode') === 'source' ? 'source' : 'live',
            searchParaphrases: paraphrases.groups,
            fileMaxMib: Number(data.get('fileMaxMib')),
            uploadQuotaGib: Number(data.get('uploadQuotaGib')) || null,
            showProfileEmail: data.get('showProfileEmail') === 'everyone',
          },
        };
      }}
      describe={(latest) => [
        { label: t('editorMode'), value: tMode(`mode.${latest.defaultEditorMode}`) },
        { label: t('profileEmail'), value: emailAudience(latest.showProfileEmail) },
        {
          label: t('paraphrases'),
          value: paraphrasesText(latest.searchParaphrases) || t('noParaphrases'),
        },
        { label: t('fileMax'), value: String(latest.fileMaxMib) },
        { label: t('uploadQuota'), value: String(latest.uploadQuotaGib ?? t('noUploadQuota')) },
      ]}
      confirm={t('confirm')}
      {...(notice && { notice })}
    >
      <SettingsItem label={t('editorMode')} help={t('editorModeHelp')}>
        <Select
          name="defaultEditorMode"
          defaultValue={draft.defaultEditorMode}
          items={editorModes.map((value) => ({ value, label: tMode(`mode.${value}`) }))}
        />
      </SettingsItem>
      <SettingsItem label={t('profileEmail')} help={t('profileEmailHelp')}>
        <Select
          name="showProfileEmail"
          defaultValue={draft.showProfileEmail ? 'everyone' : 'private'}
          items={[
            { value: 'private', label: emailAudience(false) },
            { value: 'everyone', label: emailAudience(true) },
          ]}
        />
      </SettingsItem>
      <SettingsItem
        label={t('paraphrases')}
        help={t('paraphrasesHelp')}
        guide={t('paraphrasesGuide')}
      >
        <Textarea
          name="searchParaphrases"
          rows={6}
          defaultValue={paraphrasesText(draft.searchParaphrases)}
          placeholder={t('paraphrasesExample')}
        />
      </SettingsItem>
      <SettingsItem
        label={t('fileMax')}
        help={t('fileMaxHelp', { imageMax: IMAGE_MAX_BYTES / MIB })}
        guide={t('fileMaxGuide', { max: FILE_MAX_MIB_LIMIT })}
      >
        <Input
          name="fileMaxMib"
          type="number"
          required
          min={1}
          max={FILE_MAX_MIB_LIMIT}
          step={1}
          defaultValue={String(draft.fileMaxMib)}
          className="w-32"
        />
      </SettingsItem>
      <SettingsItem
        label={t('uploadQuota')}
        help={t('uploadQuotaHelp')}
        guide={t.rich('uploadQuotaGuide', {
          max: UPLOAD_QUOTA_GIB_LIMIT,
          a: (text) => (
            <Link href="/admin/attachments" className={textLink}>
              {text}
            </Link>
          ),
        })}
      >
        <Input
          name="uploadQuotaGib"
          type="number"
          min={1}
          max={UPLOAD_QUOTA_GIB_LIMIT}
          step={1}
          defaultValue={String(draft.uploadQuotaGib ?? '')}
          className="w-32"
        />
      </SettingsItem>
    </SettingsFrame>
  );
}
