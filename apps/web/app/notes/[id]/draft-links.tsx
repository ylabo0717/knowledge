import { getTranslations } from 'next-intl/server';
import type { ApiClient, Backlink, DraftItem } from '../../../lib/api';
import { sectionForPage } from '../../../lib/api-server';
import { draftsBesideBacklinks, draftsLinkingTo } from '../../../lib/draft-display';
import { DRAFT_LINKS_ID } from '../../../lib/note-sections';
import { DraftList } from '../../draft-list';
import { hint } from '../../styles';

/** このノートへリンクしている自分の下書きの取得。本文を待たずに取り始め、欄の部品が <Suspense> の中で受け取る */
export function draftLinksForPage(
  path: string,
  api: ApiClient,
  id: string,
): Promise<DraftItem[] | null> {
  return sectionForPage(
    path,
    draftsLinkingTo(id, (query) => api.me.drafts(query)),
  );
}

/**
 * 「自分の下書きからのリンク」。バックリンク（GET /notes/{id}/backlinks）は公開中の版のリンクだけなので、手元のメモどうしのつながりは
 * 本人にだけここで見せる。「このノートへのリンク」に並んだノート（backlinks）は重ねない。なければ何も出さない
 */
export async function DraftLinks({
  drafts: loading,
  backlinks,
}: {
  drafts: Promise<DraftItem[] | null>;
  backlinks?: Promise<Backlink[] | null>;
}) {
  const t = await getTranslations('DraftLinks');
  const [drafts, linking] = await Promise.all([loading, backlinks ?? []]);
  if (drafts === null) {
    return <p className={hint}>{t('failed')}</p>;
  }
  const shown = draftsBesideBacklinks(drafts, linking);
  if (shown.length === 0) return null;
  return (
    <section aria-labelledby={DRAFT_LINKS_ID}>
      <h2 id={DRAFT_LINKS_ID}>{t('title')}</h2>
      <DraftList drafts={shown} />
    </section>
  );
}
