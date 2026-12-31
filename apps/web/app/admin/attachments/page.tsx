import { ATTACHMENT_USAGE_UPLOADERS_MAX } from '@knowledge/contract';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { forAdminPage, serverApi } from '../../../lib/api-server';
import { formatBytes } from '../../../lib/file-cards';
import { userPath } from '../../../lib/note-display';
import { headingTitle } from '../../../lib/page-title';
import { EmptyState } from '../../empty-state';
import { ScrollArea } from '../../scroll-area';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import {
  badge,
  columnHeader,
  numberCell,
  numberColumnHeader,
  rowHeader,
  table,
  textLink,
} from '../../styles';
import { SummaryTile } from '../../summary-tile';
import { AdminHeader } from '../admin-header';

export const generateMetadata = headingTitle('AttachmentUsage');

const PATH = '/admin/attachments';

/** 添付ファイルの使用量。全体の合計と、多く使っている人。管理者だけが開ける */
export default async function AttachmentUsagePage() {
  const t = await getTranslations('AttachmentUsage');
  return (
    <main>
      <AdminHeader title={t('title')} />
      <SkeletonWhenSlow kind="page" content={Usage()} />
    </main>
  );
}

async function Usage() {
  const t = await getTranslations('AttachmentUsage');
  const api = await serverApi();
  const [{ files, bytes, uploaders }, { uploadQuotaGib }] = await Promise.all([
    forAdminPage(PATH, api.admin.attachments.usage()),
    forAdminPage(PATH, api.admin.settings.get()),
  ]);
  const toSettings = (text: ReactNode) => (
    <Link href="/admin/settings" className={textLink}>
      {text}
    </Link>
  );
  return (
    <>
      <p>{t('guide')}</p>
      <dl className="m-0 mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryTile label={t('bytes')} value={formatBytes(bytes)} />
        <SummaryTile label={t('files')} value={files} />
      </dl>
      <p>
        {uploadQuotaGib === null
          ? t.rich('noLimit', { a: toSettings })
          : t.rich('limit', { quota: uploadQuotaGib, a: toSettings })}
      </p>
      <section aria-labelledby="uploaders">
        <h2 id="uploaders">{t('uploaders')}</h2>
        {uploaders.length === 0 ? (
          <EmptyState>{t('empty')}</EmptyState>
        ) : (
          <>
            <p>{t('uploadersGuide', { max: ATTACHMENT_USAGE_UPLOADERS_MAX })}</p>
            <ScrollArea label={t('uploaderTable')}>
              <table className={table}>
                <thead>
                  <tr>
                    <th scope="col" className={columnHeader}>
                      {t('name')}
                    </th>
                    <th scope="col" className={numberColumnHeader}>
                      {t('bytes')}
                    </th>
                    <th scope="col" className={numberColumnHeader}>
                      {t('files')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {uploaders.map(({ user, ...totals }) => (
                    <tr key={user.id}>
                      <th scope="row" className={rowHeader}>
                        {user.displayName}
                        {user.disabled && <span className={`${badge} ml-2`}>{t('disabled')}</span>}
                        <Link href={userPath(user.handle)} className="block font-normal">
                          @{user.handle}
                        </Link>
                      </th>
                      <td className={numberCell}>{formatBytes(totals.bytes)}</td>
                      <td className={numberCell}>{totals.files}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollArea>
          </>
        )}
      </section>
    </>
  );
}
