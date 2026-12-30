import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { sectionForPage, serverApi } from '../lib/api-server';
import { POPULAR_TAG_LIMIT, POPULAR_TAG_PHONE_LIMIT, tagBar } from '../lib/tag-bar';
import { actionLink } from './styles';
import { TagBar } from './tag-bar';

/**
 * 人気のタグ（ノートの多い順）を名前だけで横に並べる（数は並び順で伝わるので出さない。数はタグの一覧で見る）。押すとそのタグのノートの一覧（/tags/タグ）に移り、そこでは選んだタグに印（名前と ×）を付けて、もう一度押すと絞り込みを外す。
 * path はこの部品を置いたページのパス（ログインが切れたときの戻り先）。current はタグのページで絞り込んでいるタグ。タグがないときと取れなかったときは、何も出さない（一覧はそのまま出す）
 */
export async function PopularTags({
  path,
  current,
  beside = false,
}: {
  path: string;
  current?: string;
  /** 広い画面（xl 以上）で一覧の右に置く。一覧から離れて何の並びか分かりにくいので、名前を出す */
  beside?: boolean;
}) {
  const t = await getTranslations('PopularTags');
  const api = await serverApi();
  const listed = await sectionForPage(path, api.tags.list({}));
  const items = tagBar(listed?.tags ?? [], {
    limit: POPULAR_TAG_LIMIT,
    phoneLimit: POPULAR_TAG_PHONE_LIMIT,
    current,
  });
  if (items.length === 0) return null;
  return (
    <nav aria-label={t('title')}>
      {beside && (
        // 読み上げの名前は nav に付けている
        <p aria-hidden="true" className="mt-0 mb-3 font-bold text-meta text-muted max-xl:hidden">
          {t('title')}
        </p>
      )}
      <TagBar items={items} clearHref="/">
        <li className={beside ? 'ml-1.5 xl:ml-0' : 'ml-1.5'}>
          <Link href="/tags" className={`${actionLink} text-meta`}>
            {t('all')}
          </Link>
        </li>
      </TagBar>
    </nav>
  );
}
