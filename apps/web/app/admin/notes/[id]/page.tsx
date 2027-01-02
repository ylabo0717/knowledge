import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { ClientMessages } from '../../../../i18n/client-messages';
import { forPage, serverApi } from '../../../../lib/api-server';
import { headingTitle } from '../../../../lib/page-title';
import { FreshOnOpen } from '../../../fresh-on-open';
import { textLink } from '../../../styles';
import { AdminHeader } from '../../admin-header';
import { AdminNoteReader } from './admin-note-reader';

type Params = Promise<{ id: string }>;

export const generateMetadata = headingTitle('AdminNote');

/**
 * 管理者としてノートを読む。ほかの人の非公開ノートも読めるが、読んだことは監査ログに残る。
 * 開いただけでは読まず、ボタンで確かめてから API（POST /admin/notes/{id}/read）を呼ぶ。管理者でなければ、ほかの管理画面と同じく 404 の画面にする（API も断る）
 */
export default function AdminNotePage({ params }: { params: Params }) {
  return (
    <main>
      <Suspense fallback={null}>
        <Reader params={params} />
      </Suspense>
    </main>
  );
}

async function Reader({ params }: { params: Params }) {
  const { id } = await params;
  const api = await serverApi();
  const me = await forPage(`/admin/notes/${encodeURIComponent(id)}`, api.me.get());
  if (me.role !== 'admin') notFound();
  const t = await getTranslations('AdminNote');
  return (
    <>
      <AdminHeader
        title={t('title')}
        guide={t.rich('guide', {
          a: (label) => (
            <Link href="/admin/audit-logs" className={textLink}>
              {label}
            </Link>
          ),
        })}
      />
      <ClientMessages names={['AdminNoteReader', 'BodyWords', 'BodyCards', 'Figure']}>
        {/* 開き直しても、前に読んだ本文は出さず、もう一度確かめさせる */}
        <FreshOnOpen>
          <AdminNoteReader id={id} />
        </FreshOnOpen>
      </ClientMessages>
    </>
  );
}
