import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { FollowFailure } from '../lib/follows';
import { loginPath } from '../lib/next-path';
import { textLink } from './styles';

/** フォロー・ミュートする・やめるを送れなかったわけ。ログインが切れていれば、いまの画面に戻るログインし直しのリンクを添える。押したあとにブラウザーでだけ出す */
export function FollowAlert({ failure }: { failure: FollowFailure }) {
  const t = useTranslations('Follow');
  return (
    // w-0 は、ボタンの隣に収まる欄を、長い知らせで広げないため
    <p role="alert" className="m-0 w-0 min-w-full text-danger text-meta">
      {failure.message}
      {failure.relogin && (
        <>
          {' '}
          <Link
            href={loginPath(`${window.location.pathname}${window.location.search}`)}
            className={`${textLink} whitespace-nowrap`}
          >
            {t('logIn')}
          </Link>
        </>
      )}
    </p>
  );
}
