'use client';

import { safe } from '@orpc/client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { RefreshIcon } from '../../../components/ui/icons';
import { browserApi, type CommentThread } from '../../../lib/api';
import type { gainedReaders } from '../../../lib/audience';
import { closedOf } from '../../../lib/note-display';
import { COMMENTS_ID } from '../../../lib/note-sections';
import { useNoteWords } from '../../../lib/use-note-words';
import { Failure } from '../../failure-message';
import { textLink } from '../../styles';

/** 新しく読める人に見えるもののうち、開いたページの内容では古いかもしれないもの */
type Found =
  | { kind: 'loading' }
  /** comments は、返信も入れたコメントの数。changed は、確定した版と違う下書きがあるか */
  | { kind: 'loaded'; comments: number; changed: boolean }
  | { kind: 'failed' };

const countComments = (threads: readonly CommentThread[]): number =>
  threads.reduce((sum, { deleted, replies }) => sum + (deleted ? 0 : 1) + replies.length, 0);

/**
 * 公開範囲を広げる前に確かめるものを、広げる選択をしたとき（active）に読む。ページを開いたあとに、コメントが付いたり、
 * ほかの画面で書き直したりしていることがあるので、ページの内容は使わない。active でなければ null
 */
export function useWideningCheck(id: string, active: boolean) {
  const [found, setFound] = useState<Found>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies(attempt): もう一度確かめるたびに読み直す
  useEffect(() => {
    if (!active) return;
    let current = true;
    void Promise.all([
      safe(browserApi.comments.list({ id })),
      safe(browserApi.notes.getDraft({ id })),
    ]).then(([list, draft]) => {
      if (!current) return;
      setFound(
        list.error === null && draft.error === null
          ? {
              kind: 'loaded',
              comments: countComments(list.data.comments),
              changed: draft.data.hasUnpublishedChanges,
            }
          : { kind: 'failed' },
      );
    });
    return () => {
      current = false;
      // 次に広げる選択をしたとき、前に読んだものを一瞬でも見せない
      setFound({ kind: 'loading' });
    };
  }, [id, active, attempt]);
  return active ? { found, retry: () => setAttempt((n) => n + 1) } : null;
}

/**
 * 公開範囲を広げると、だれに、どの版とコメントが見えるようになるかを、反映する前に出す。見えるのは確定した版だけなので、
 * 確定していない変更があれば、先に確定できるよう書く画面へ案内する
 */
export function WideningCheck({
  id,
  visibility,
  publishedRevision,
  gained,
  check: { found, retry },
}: {
  id: string;
  /** いまの公開範囲 */
  visibility: Parameters<typeof closedOf>[0];
  publishedRevision: number;
  gained: NonNullable<ReturnType<typeof gainedReaders>>;
  check: NonNullable<ReturnType<typeof useWideningCheck>>;
}) {
  const t = useTranslations('Visibility.widen');
  const { joinNames } = useNoteWords();
  const note = `/notes/${encodeURIComponent(id)}`;
  return (
    <>
      <ul className="wrap-anywhere m-0 pl-5">
        {gained !== 'everyone' && (
          <li>{t('readers', { count: gained.length, names: joinNames(gained) })}</li>
        )}
        <li>
          {t.rich('revision', {
            revision: publishedRevision,
            a: (text) => (
              <Link href={`${note}/revisions/${publishedRevision}?view=full`} className={textLink}>
                {text}
              </Link>
            ),
          })}
        </li>
        {found.kind === 'loading' && <li>{t('loading')}</li>}
        {found.kind === 'loaded' && found.changed && (
          <li>
            {t.rich('changed', {
              ...closedOf(visibility),
              a: (text) => (
                <Link href={`${note}/edit`} className={textLink}>
                  {text}
                </Link>
              ),
            })}
          </li>
        )}
        {found.kind === 'loaded' && (
          <li>
            {found.comments === 0
              ? t('noComments')
              : t.rich('comments', {
                  count: found.comments,
                  a: (text) => (
                    <a href={`#${COMMENTS_ID}`} className={textLink}>
                      {text}
                    </a>
                  ),
                })}
          </li>
        )}
      </ul>
      {found.kind === 'failed' && (
        <>
          <Failure className="m-0">{t('failed')}</Failure>
          <Button className="justify-self-start" onClick={retry}>
            <RefreshIcon />
            {t('retry')}
          </Button>
        </>
      )}
    </>
  );
}
