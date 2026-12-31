import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../../../i18n/client-messages';
import { findForPage, forPage, serverApi } from '../../../../../lib/api-server';
import { getNoteWords } from '../../../../../lib/get-note-words';
import { sectionData } from '../../../../../lib/page-failure';
import { dataTitle, notFoundTitle } from '../../../../../lib/page-title';
import { publicationAudience } from '../../../../../lib/restricted-audience';
import { addedLines, changedTags } from '../../../../../lib/revision-diff';
import {
  adjacentRevisions,
  compareBase,
  parseRevisionNumber,
  type RevisionPageView,
  revisionPagePath,
} from '../../../../../lib/revision-display';
import { PageHeader } from '../../../../page-header';
import { SkeletonWhenSlow } from '../../../../skeleton-when-slow';
import { actionLink, hint, notice, textLink } from '../../../../styles';
import { RereadIfTrashed } from '../../../../trashed-note';
import { CurrentNoteNotice } from '../current-note-notice';
import { RevisionMeta } from '../revision-meta';
import { BaseChooser, ComparedRevisions, DiffLegend, UnlinedNotice } from './compare';
import { LineDiff } from './line-diff';
import { RestoreButton } from './restore-button';

type Params = Promise<{ id: string; number: string }>;
type SearchParams = Promise<{ view?: string | string[]; from?: string | string[] }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const t = await getTranslations('PageTitles');
  const { displayTitle } = await getNoteWords();
  const { id, number: param } = await params;
  const number = parseRevisionNumber(param);
  if (number === null) return notFoundTitle();
  // 版の全文は差分の相手を決めてから取るので、題は一覧から取る
  const list = (await serverApi()).revisions.list({ id });
  return dataTitle(
    list.then(({ revisions }) => {
      const revision = revisions.find((r) => r.number === number);
      return revision ? t('revision', { title: displayTitle(revision.title), number }) : null;
    }),
  );
}

/**
 * 版の全文の画面。既定では 1 つ前の版からの行ごとの差分を出し（最初の版はすべての行を足した行として出す）、?view=full で Markdown の全文を出す。
 * ?from= で比較元に古い版を選ぶと、間の版を飛ばしてその版と直接比べる（前回読んだ版からの変更を見るため）。比較元と比較先はいつも明示する。
 * 題が前の版と違えば、その変更も出す。前後の版へ移れる。持ち主と共同編集者には「このバージョンに戻す」を出す。
 * 読める版は版の履歴と同じで、読めない版とない版は 404 の画面にする。1 つ前・1 つ後の版も版の履歴に並ぶ版からたどるので、
 * ほかの人には見せた版どうしを比べる。ログインが要る
 */
export default function RevisionPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  return (
    <main>
      <SkeletonWhenSlow kind="page" content={RevisionView({ params, searchParams })} />
    </main>
  );
}

async function RevisionView({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const t = await getTranslations('Revisions');
  const { displayTitle } = await getNoteWords();
  const [{ id, number: param }, { view: viewParam, from }] = await Promise.all([
    params,
    searchParams,
  ]);
  const number = parseRevisionNumber(param);
  if (number === null) notFound();
  const view: RevisionPageView = viewParam === 'full' ? 'full' : 'diff';
  const listPath = `/notes/${encodeURIComponent(id)}/revisions`;
  const pathOf = (n: number, v: RevisionPageView) => revisionPagePath(id, n, v);
  // 見せ方の切り替えとログインの戻り先では、選んだ比較元を残す
  const viewPath = (v: RevisionPageView) => revisionPagePath(id, number, v, from);
  const path = viewPath(view);
  const api = await serverApi();
  const [{ publishedRevision, revisions }, draft] = await Promise.all([
    // 比べる版、前後の版へのリンク、「公開中」の印に使う。並ぶのはこの人が読める版だけ
    forPage(path, api.revisions.list({ id })),
    // 下書きを読めるのは持ち主と共同編集者だけ。その人にだけ「このバージョンに戻す」を出す。取れなければ出さない
    findForPage(path, sectionData(api.notes.getDraft({ id }))),
  ]);
  const closed = draft ? publicationAudience(draft).closed : 'no';
  const { older, newer } = adjacentRevisions(revisions, number);
  // 差分は既定でこの人が読める 1 つ前の版と、選べばこの人がいま読める古い版と比べる。比べる版がない（最初の版）ときと全文では比べない
  const compare = compareBase(revisions, number, from);
  const base = view === 'diff' && compare.base !== null ? compare.base : undefined;
  const [revision, current] = await Promise.all([
    forPage(
      path,
      api.revisions.get(base === undefined ? { id, number } : { id, number, diff: base }),
    ),
    // 履歴の「公開中」は情報の有効性を示さない。全文では本人の権限で現在の状態だけを取得する。
    view === 'full' && publishedRevision !== null
      ? forPage(path, api.notes.get({ id, format: 'none' }))
      : null,
  ]);
  const titleChange =
    revision.diff !== undefined && revision.diff.title !== revision.title
      ? { from: revision.diff.title, to: revision.title }
      : null;
  const tags = revision.diff && changedTags(revision.diff.tags, revision.tags);
  const lines = revision.diff?.lines ?? addedLines(revision.markdown);
  const bodyChanged = lines.some((line) => line.op !== 'equal');

  return (
    <article>
      <RereadIfTrashed id={id} />
      <PageHeader
        title={
          <>
            {t('number', { number })}
            <span className="ml-3 font-normal">{displayTitle(revision.title)}</span>
          </>
        }
        back={{ href: listPath, label: t('backToList') }}
      />
      <RevisionMeta revision={revision} published={number === publishedRevision} closed={closed} />
      {draft && (
        <div className="my-3">
          <ClientMessages names={['RestoreRevision']}>
            <RestoreButton
              key={draft.version}
              version={draft.version}
              id={id}
              number={number}
              state={
                publishedRevision === null ? 'draft' : closed === 'yes' ? 'closed' : 'published'
              }
            />
          </ClientMessages>
        </div>
      )}
      <nav
        aria-label={t('nav')}
        className="my-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
      >
        <div className="flex gap-4">
          <ViewLink href={viewPath('diff')} current={view === 'diff'}>
            {t('changes')}
          </ViewLink>
          <ViewLink href={viewPath('full')} current={view === 'full'}>
            {t('full')}
          </ViewLink>
        </div>
        <div className="flex gap-4">
          {older !== null && (
            <Link href={pathOf(older, view)} className={actionLink}>
              {t('older', { older })}
            </Link>
          )}
          {newer !== null && (
            <Link href={pathOf(newer, view)} className={actionLink}>
              {t('newer', { newer })}
            </Link>
          )}
        </div>
      </nav>
      {view === 'full' ? (
        <>
          <CurrentNoteNotice id={id} current={current} />
          {/* 見出しからコピーした「この版の全文」のリンクでも来るので、当時の原文で、いまの版とは限らないことを書く */}
          <p className={hint}>
            {publishedRevision !== null && publishedRevision !== number
              ? t('originalOutdated', { number, published: publishedRevision, closed })
              : t('original', { number })}
          </p>
          {revision.tags.length > 0 && (
            <p className="wrap-anywhere">{t('tags', { tags: revision.tags.join(' · ') })}</p>
          )}
          {revision.markdown === '' ? (
            <p>{t('empty')}</p>
          ) : (
            <pre className="m-0 rounded-control bg-subtle-bg p-4 font-mono text-code whitespace-pre-wrap wrap-anywhere">
              {revision.markdown}
            </pre>
          )}
        </>
      ) : (
        <>
          {compare.kind === 'unavailable' && (
            <p role="status" className={notice}>
              {t('unavailable', {
                requested: compare.requested,
                number,
                compared: base === undefined ? 'no' : 'yes',
                base: base ?? '',
              })}
              {publishedRevision !== null && publishedRevision !== number && (
                <>
                  {' '}
                  <Link href={`/notes/${encodeURIComponent(id)}`} className={textLink}>
                    {t('readLatest', { publishedRevision, closed })}
                  </Link>
                </>
              )}
            </p>
          )}
          {base === undefined ? (
            <p className={hint}>
              {t('firstRevision', {
                first: number === 1 ? 'yes' : 'no',
                body: lines.length === 0 ? 'empty' : bodyChanged ? 'changed' : 'same',
              })}
            </p>
          ) : (
            <ComparedRevisions
              revisions={revisions}
              closed={closed}
              base={base}
              number={number}
              publishedRevision={publishedRevision}
            />
          )}
          <BaseChooser
            action={pathOf(number, 'diff')}
            revisions={revisions}
            number={number}
            base={base ?? null}
          />
          {tags && tags.added.length > 0 && (
            <p className="wrap-anywhere">{t('tagsAdded', { tags: tags.added.join(' · ') })}</p>
          )}
          {tags && tags.removed.length > 0 && (
            <p className="wrap-anywhere">{t('tagsRemoved', { tags: tags.removed.join(' · ') })}</p>
          )}
          {titleChange && (
            <p>
              {t.rich('titleChanged', {
                from: displayTitle(titleChange.from),
                to: displayTitle(titleChange.to),
                del: (text) => <del>{text}</del>,
                ins: (text) => <ins className="no-underline">{text}</ins>,
              })}
            </p>
          )}
          {base !== undefined && (
            <>
              {bodyChanged ? (
                <DiffLegend lines={lines} base={base} number={number} />
              ) : (
                <p className={hint}>{lines.length === 0 ? t('empty') : t('bodySame')}</p>
              )}
              <UnlinedNotice id={id} lines={lines} base={base} number={number} closed={closed} />
            </>
          )}
          {lines.length > 0 && <LineDiff lines={lines} />}
        </>
      )}
    </article>
  );
}

/** 見せ方を切り替えるリンク。いま出している方は太字にし、aria-current を付ける */
function ViewLink({
  href,
  current,
  children,
}: {
  href: string;
  current: boolean;
  children: string;
}) {
  return (
    <Link
      href={href}
      aria-current={current ? 'page' : undefined}
      className={`${actionLink} ${current ? 'font-semibold text-fg no-underline' : ''}`}
    >
      {children}
    </Link>
  );
}
