import { useTranslations } from 'next-intl';
import { ClientMessages } from '../../i18n/client-messages';
import { forPage, serverApi } from '../../lib/api-server';
import { headingTitle } from '../../lib/page-title';
import { PageHeader } from '../page-header';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { TrashList } from './trash-list';

export const generateMetadata = headingTitle('Trash');

/**
 * 自分のゴミ箱。書く画面の「ゴミ箱に移す」で移したノートを、移した日時の新しい順に並べ、「戻す」で元に戻すか、「完全に削除」で 30 日を待たずに消す。
 * ゴミ箱のノートは戻すまで本人にも読めないので、題はリンクにしない。ログインが要る
 */
export default function TrashPage() {
  const t = useTranslations('Trash');
  return (
    <main data-layout="list">
      <PageHeader title={t('title')} guide={t('guide')} />
      <SkeletonWhenSlow kind="list" content={Trash()} />
    </main>
  );
}

async function Trash() {
  const api = await serverApi();
  const { notes } = await forPage('/trash', api.notes.listTrash());
  return (
    <ClientMessages names={['TrashList']}>
      <TrashList notes={notes} />
    </ClientMessages>
  );
}
