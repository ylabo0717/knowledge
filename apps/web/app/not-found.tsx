import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { HomeIcon, SearchIcon } from '../components/ui/icons';
import { newSearchPath } from '../lib/note-display';
import { headingTitle } from '../lib/page-title';
import { AppMark } from './app-mark';
import { PageHeader } from './page-header';
import { actions, linkButton } from './styles';
import { UnlessTrashed } from './trashed-note';

export const generateMetadata = headingTitle('NotFound');

/**
 * ページが見つからないとき（ない URL と、API が 404 を返したページ）。
 * ノートは非公開にされたりゴミ箱に移されたりすると、持ち主のほかの人には 404 になるので、その場合もあると伝える。
 * 自分がこのタブでゴミ箱へ移したノートなら、ゴミ箱の画面へ移る（UnlessTrashed）
 */
export default function NotFound() {
  const t = useTranslations('NotFound');
  return (
    <main>
      <UnlessTrashed>
        <div className="py-8 text-center">
          <PageHeader mark={<AppMark />} title={t('title')} />
          <p className="text-balance text-muted">{t('description')}</p>
          <div className={`${actions} mt-6 justify-center`}>
            <Link href="/" className={linkButton('primary')}>
              <HomeIcon />
              {t('home')}
            </Link>
            <Link href={newSearchPath()} className={linkButton()}>
              <SearchIcon />
              {t('searchNotes')}
            </Link>
          </div>
        </div>
      </UnlessTrashed>
    </main>
  );
}
