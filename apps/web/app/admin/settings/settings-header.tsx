import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { segments } from '../../../components/ui/surface';
import { segmentLink } from '../../styles';
import { AdminHeader } from '../admin-header';

/** 全体設定の画面と、タブの名前（SettingsTabs の page）のキー */
const pages = [
  ['general', '/admin/settings'],
  ['siteGuide', '/admin/settings/about'],
  ['announcement', '/admin/settings/announcement'],
  ['login', '/admin/settings/login'],
  ['sso', '/admin/settings/sso'],
  ['mail', '/admin/settings/mail'],
  ['mailTemplates', '/admin/settings/mail-templates'],
  ['semanticSearch', '/admin/settings/semantic-search'],
  ['usageRecords', '/admin/settings/usage-records'],
] as const;

/** 全体設定の画面の頭。見出しと、画面を切り替えるタブを出す */
export function SettingsHeader({ page }: { page: (typeof pages)[number][0] }) {
  const tSettings = useTranslations('GlobalSettings');
  const t = useTranslations('SettingsTabs');
  return (
    <>
      <AdminHeader title={tSettings('title')} />
      <nav aria-label={t('pages')} className={`${segments} mb-6 text-body`}>
        {pages.map(([name, href]) => (
          <Link key={name} href={href} aria-current={name === page} className={segmentLink}>
            {t(`page.${name}`)}
          </Link>
        ))}
      </nav>
    </>
  );
}
