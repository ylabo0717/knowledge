import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { MailTemplate } from '../../../../lib/api';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { settingsTitle } from '../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { badge, card, noteList, textLink } from '../../../styles';
import { AdminHeader } from '../../admin-header';
import { SettingsTabs } from '../settings-tabs';

export const generateMetadata = settingsTitle('mailTemplates');

/** 全体設定の「メールの文面」。送るメールの種類を並べる。管理者だけが開ける（ほかの人には 404 の画面を出す） */
export default async function MailTemplatesPage() {
  const t = await getTranslations('GlobalSettings');
  return (
    <main>
      <AdminHeader title={t('title')} />
      <SettingsTabs page="mailTemplates" />
      <p>
        {t.rich('mailTemplatesGuide', {
          a: (label) => (
            <Link href="/admin/audit-logs" className={textLink}>
              {label}
            </Link>
          ),
        })}
      </p>
      <SkeletonWhenSlow kind="page" content={Templates()} />
    </main>
  );
}

async function Templates() {
  const api = await serverApi();
  const { templates } = await forAdminPage(
    '/admin/settings/mail-templates',
    api.admin.mailTemplates.list(),
  );
  return (
    <ul className={noteList}>
      {templates.map((template) => (
        <Kind key={template.kind} template={template} />
      ))}
    </ul>
  );
}

function Kind({ template: { kind, customized } }: { template: MailTemplate }) {
  const t = useTranslations('MailTemplates');
  return (
    <li className={card}>
      <Link href={`/admin/settings/mail-templates/${kind}`} className="font-semibold">
        {t(`kind.${kind}.name`)}
      </Link>
      {customized && <span className={`${badge} ml-2 whitespace-nowrap`}>{t('customized')}</span>}
      <p className="mt-1 mb-0 text-meta text-muted">{t(`kind.${kind}.guide`)}</p>
    </li>
  );
}
