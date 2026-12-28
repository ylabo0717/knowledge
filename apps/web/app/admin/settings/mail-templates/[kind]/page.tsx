import Link from 'next/link';
import { notFound } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { cache } from 'react';
import { ArrowLeftIcon } from '../../../../../components/ui/icons';
import { ClientMessages } from '../../../../../i18n/client-messages';
import type { MailTemplate } from '../../../../../lib/api';
import { forAdminPage, serverApi } from '../../../../../lib/api-server';
import { dataTitle } from '../../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../../skeleton-when-slow';
import { actionLink } from '../../../../styles';
import { SettingsDraft } from '../../settings-draft';
import { MailTemplateForm } from './mail-template-form';

type Params = Promise<{ kind: string }>;

const readTemplate = cache(async (kind: string): Promise<MailTemplate | null> => {
  const api = await serverApi();
  const { templates } = await forAdminPage(
    `/admin/settings/mail-templates/${encodeURIComponent(kind)}`,
    api.admin.mailTemplates.list(),
  );
  return templates.find((template) => template.kind === kind) ?? null;
});

export async function generateMetadata({ params }: { params: Params }) {
  const { kind } = await params;
  const [t, tPage] = await Promise.all([
    getTranslations('MailTemplates'),
    getTranslations('PageTitles'),
  ]);
  return dataTitle(
    readTemplate(kind).then(
      (template) => template && tPage('mailTemplate', { kind: t(`kind.${template.kind}.name`) }),
    ),
  );
}

/** メール 1 種類の文面を変える画面。管理者だけが開ける（ほかの人と、知らない種類には 404 の画面を出す） */
export default function MailTemplatePage({ params }: { params: Params }) {
  return (
    <main>
      <SkeletonWhenSlow kind="page" keepsInput content={Template({ params })} />
    </main>
  );
}

async function Template({ params }: { params: Params }) {
  const { kind } = await params;
  const api = await serverApi();
  const [template, me] = await Promise.all([
    readTemplate(kind),
    forAdminPage(`/admin/settings/mail-templates/${encodeURIComponent(kind)}`, api.me.get()),
  ]);
  if (template === null) notFound();
  return (
    <ClientMessages names={['MailTemplates', 'SettingsFrame']}>
      <TemplateView template={template} userId={me.id} />
    </ClientMessages>
  );
}

function TemplateView({ template, userId }: { template: MailTemplate; userId: string }) {
  const t = useTranslations('MailTemplates');
  return (
    <>
      <Link href="/admin/settings/mail-templates" className={actionLink}>
        <ArrowLeftIcon />
        {t('back')}
      </Link>
      <h1>{t(`kind.${template.kind}.name`)}</h1>
      <p>{t(`kind.${template.kind}.guide`)}</p>
      {/* 破棄の確認でフォームを作り直しても、押したリンクは移動するまで残す。 */}
      <SettingsDraft key={`${userId}:${template.kind}`}>
        <MailTemplateForm initial={template} />
      </SettingsDraft>
    </>
  );
}
