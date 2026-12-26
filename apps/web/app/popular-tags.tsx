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
export async function PopularTags({ path, current }: { path: string; current?: string }) {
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
      <TagBar items={items} clearHref="/">
        <li className="ml-1.5">
          <Link href="/tags" className={`${actionLink} text-meta`}>
            {t('all')}
          </Link>
        </li>
      </TagBar>
    </nav>
  );
}
