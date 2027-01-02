'use client';

import {
  FILE_MAX_MIB_LIMIT,
  IMAGE_MAX_BYTES,
  LINK_CARD_EXCLUDED_HOSTS_MAX,
  linkCardExcludedHost,
  MIB,
  UPLOAD_QUOTA_GIB_LIMIT,
} from '@knowledge/contract';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Input } from '../../../components/ui/input';
import { Select } from '../../../components/ui/select';
import { Textarea } from '../../../components/ui/textarea';
import { browserApi, type SiteSettings } from '../../../lib/api';
import { editorModes } from '../../../lib/editor-mode';
import { listFromText } from '../../../lib/list-from-text';
import { paraphrasesFromText, paraphrasesText } from '../../../lib/search-paraphrases';
import { settingsKey } from '../../../lib/settings-saver';
import { useNoteWords } from '../../../lib/use-note-words';
import { RowItem } from '../../settings/row-item';
import { textLink } from '../../styles';
import { SettingsFrame } from './settings-frame';
import { labelOf, TimeZoneField, type TimeZoneOption } from './time-zone-field';

/** 全体設定の「全般」のフォーム */
export function SettingsForm({
  initial,
  zones,
  draft = initial,
  notice,
}: {
  /** 開いたときの全体設定 */
  initial: SiteSettings;
  /** 選べる時間帯と、その名前 */
  zones: TimeZoneOption[];
  /** 欄に入れておく値。利用状況から言い換えを足しに来たときは、開いたときの設定と違う */
  draft?: SiteSettings;
  /** 開いたときに出す知らせ */
  notice?: { status?: string; error?: string };
}) {
  const t = useTranslations('GlobalSettingsForm');
  const tParaphrases = useTranslations('SearchParaphrases');
  const tMode = useTranslations('EditorMode');
  const router = useRouter();
  const { timeZone } = useNoteWords();
  const emailAudience = (shared: boolean) => (shared ? t('everyone') : t('privateEmail'));
  const linkDisplay = (shown: boolean) => (shown ? t('linkCardsShown') : t('linkCardsOff'));
  return (
    <SettingsFrame<SiteSettings, SiteSettings>
      initial={initial}
      update={async (input) => {
        const saved = await browserApi.admin.settings.update(input);
        // ヘッダーなどの「今日」も、保存した時間帯ですぐ出す
        if (saved.timeZone !== timeZone) router.refresh();
        return saved;
      }}
      keyOf={settingsKey}
      read={(data) => {
        // 言い換えの辞書の形は送る前に契約で確かめ、直す行を伝える
        const paraphrases = paraphrasesFromText(
          String(data.get('searchParaphrases') ?? ''),
          tParaphrases,
        );
        if ('error' in paraphrases) return paraphrases;
        const excluded = listFromText(
          String(data.get('linkCardExcludedHosts') ?? ''),
          /\n/,
          linkCardExcludedHost,
        );
        if ('invalid' in excluded) return { error: t('invalidSite', { site: excluded.invalid }) };
        if (excluded.items.length > LINK_CARD_EXCLUDED_HOSTS_MAX) {
          return { error: t('tooManySites', { max: LINK_CARD_EXCLUDED_HOSTS_MAX }) };
        }
        const zone = String(data.get('timeZone') ?? '');
        if (zone === '') return { error: t('chooseTimeZone') };
        return {
          settings: {
            timeZone: zone,
            defaultEditorMode: data.get('defaultEditorMode') === 'source' ? 'source' : 'live',
            searchParaphrases: paraphrases.groups,
            fileMaxMib: Number(data.get('fileMaxMib')),
            uploadQuotaGib: Number(data.get('uploadQuotaGib')) || null,
            showProfileEmail: data.get('showProfileEmail') === 'everyone',
            linkCards: data.get('linkCards') === 'shown',
            linkCardExcludedHosts: excluded.items,
          },
        };
      }}
      describe={(latest) => [
        { label: t('timeZone'), value: labelOf(zones, latest.timeZone) },
        { label: t('editorMode'), value: tMode(`mode.${latest.defaultEditorMode}`) },
        { label: t('profileEmail'), value: emailAudience(latest.showProfileEmail) },
        { label: t('linkCards'), value: linkDisplay(latest.linkCards) },
        {
          label: t('excludedSites'),
          value: latest.linkCardExcludedHosts.join('\n') || t('noExcludedSites'),
        },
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
      <RowItem label={t('timeZone')} help={t('timeZoneHelp')}>
        <TimeZoneField zones={zones} defaultValue={draft.timeZone} />
      </RowItem>
      <RowItem label={t('editorMode')} help={t('editorModeHelp')}>
        <Select
          name="defaultEditorMode"
          defaultValue={draft.defaultEditorMode}
          items={editorModes.map((value) => ({ value, label: tMode(`mode.${value}`) }))}
        />
      </RowItem>
      <RowItem label={t('profileEmail')} help={t('profileEmailHelp')}>
        <Select
          name="showProfileEmail"
          defaultValue={draft.showProfileEmail ? 'everyone' : 'private'}
          items={[
            { value: 'private', label: emailAudience(false) },
            { value: 'everyone', label: emailAudience(true) },
          ]}
        />
      </RowItem>
      <RowItem label={t('linkCards')} help={t('linkCardsHelp')}>
        <Select
          name="linkCards"
          defaultValue={draft.linkCards ? 'shown' : 'off'}
          items={[
            { value: 'shown', label: linkDisplay(true) },
            { value: 'off', label: linkDisplay(false) },
          ]}
        />
      </RowItem>
      <RowItem
        label={t('excludedSites')}
        help={t('excludedSitesHelp')}
        guide={t('excludedSitesGuide')}
      >
        <Textarea
          name="linkCardExcludedHosts"
          rows={3}
          defaultValue={draft.linkCardExcludedHosts.join('\n')}
          placeholder="example.com"
        />
      </RowItem>
      <RowItem label={t('paraphrases')} help={t('paraphrasesHelp')} guide={t('paraphrasesGuide')}>
        <Textarea
          name="searchParaphrases"
          rows={6}
          defaultValue={paraphrasesText(draft.searchParaphrases)}
          placeholder={t('paraphrasesExample')}
        />
      </RowItem>
      <RowItem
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
      </RowItem>
      <RowItem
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
      </RowItem>
    </SettingsFrame>
  );
}
