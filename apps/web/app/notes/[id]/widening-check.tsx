'use client';

import { safe } from '@orpc/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { browserApi, type CommentThread } from '../../../lib/api';
import type { Audience, ChosenPeople } from '../../../lib/audience';
import { COMMENTS_ID } from '../../../lib/note-sections';
import { publicationAudience } from '../../../lib/restricted-audience';
import { revisionPagePath } from '../../../lib/revision-display';
import { useNoteWords } from '../../../lib/use-note-words';
import { Failure } from '../../failure-message';
import { textLink } from '../../styles';
import { SectionRetry } from './section';

/**
 * 新しく読める人に見えるもののうち、開いたページの内容では古いかもしれないもの。
 * retrying は、「再読み込み」で読み直している間か。その間も failed のままにして、押したボタンとフォーカスを残す
 */
type Found =
  | { kind: 'loading' }
  /** comments は、返信も入れたコメントの数。changed は、確定した版と違う下書きがあるか */
  | {
      kind: 'loaded';
      comments: number;
      commentVersion: string;
      changed: boolean;
      refused?: 'commentsMoved' | 'moved';
    }
  | {
      kind: 'failed';
      commentVersion?: string;
      message: 'failed' | 'failedToRecheck' | 'failedAfterConflict';
      retrying?: boolean;
    };

const countComments = (threads: readonly CommentThread[]): number =>
  threads.reduce((sum, { deleted, replies }) => sum + (deleted ? 0 : 1) + replies.length, 0);

async function read(id: string): Promise<Exclude<Found, { kind: 'loading' }>> {
  const [list, draft] = await Promise.all([
    safe(browserApi.comments.list({ id })),
    safe(browserApi.notes.getDraft({ id })),
  ]);
  if (list.error !== null || draft.error !== null) return { kind: 'failed', message: 'failed' };
  return {
    kind: 'loaded',
    commentVersion: list.data.commentVersion,
    comments: countComments(list.data.comments),
    changed: draft.data.hasUnpublishedChanges,
  };
}

/**
 * 公開範囲を広げる前に確かめるものを、広げる選択をしたとき（active）に読む。ページを開いたあとに、コメントが付いたり、
 * ほかの画面で書き直したりしていることがあるので、ページの内容は使わない。active でない間は loading のまま。
 * 見せたあとにもコメントは付くので、反映する直前に recheck で読み直し、見せたものと違えば新しいものを見せて、反映させない。
 * 件数を見た人が中身も確かめられるよう、ページのコメントの一覧も読み直す
 */
export function useWideningCheck(id: string, active: boolean) {
  const [found, setFound] = useState<Found>({ kind: 'loading' });
  const { refresh } = useRouter();
  useEffect(() => {
    if (!active) return;
    let current = true;
    void read(id).then((now) => {
      if (!current) return;
      setFound(now);
      if (now.kind === 'loaded' && now.comments > 0) refresh();
    });
    return () => {
      current = false;
      // 次に広げる選択をしたとき、前に読んだものを一瞬でも見せない
      setFound({ kind: 'loading' });
    };
  }, [id, active, refresh]);
  function refuse(latest: Found) {
    setFound((shown) => (shown === found ? latest : shown));
    refresh();
  }
  return {
    found,
    commentVersion: found.kind === 'loading' ? undefined : found.commentVersion,
    blocked:
      found.kind === 'loading' ||
      (found.kind === 'failed' &&
        (found.message === 'failedAfterConflict' || found.retrying === true)),
    onCommentsChanged: async () => {
      const now = await read(id);
      refuse(
        now.kind === 'failed'
          ? { kind: 'failed', message: 'failedAfterConflict' }
          : { ...now, refused: 'commentsMoved' },
      );
    },
    /** 確かめられなかったときの「再読み込み」 */
    retry: async () => {
      if (found.kind !== 'failed') return;
      const retrying: Found = { ...found, retrying: true };
      setFound(retrying);
      const now = await read(id);
      const latest = now.kind === 'failed' ? found : now;
      setFound((shown) => (shown === retrying ? latest : shown));
      if (now.kind === 'loaded') refresh();
    },
    /** 見せたものから変わっていなければ true。確かめられなかったことを見せていたなら、分かったうえで押しているので、読み直さない */
    recheck: async (): Promise<boolean> => {
      if (found.kind !== 'loaded') return true;
      const now = await read(id);
      if (now.kind === 'failed') {
        refuse({ ...now, commentVersion: found.commentVersion, message: 'failedToRecheck' });
        return false;
      }
      const commentsChanged = now.commentVersion !== found.commentVersion;
      if (!commentsChanged && now.changed === found.changed) return true;
      refuse({ ...now, refused: commentsChanged ? 'commentsMoved' : 'moved' });
      return false;
    },
  };
}

/**
 * 公開範囲を広げると、だれに、どの版とコメントが見えるようになるかを、反映する前に出す。見えるのは確定した版だけなので、
 * 確定していない変更があれば、先に確定できるよう書く画面へ案内する
 */
export function WideningCheck({
  id,
  applied,
  publishedRevision,
  gained,
  check: { found, retry },
}: {
  id: string;
  /** 反映済みの公開範囲と指定読者、共同編集者 */
  applied: Audience & ChosenPeople;
  publishedRevision: number;
  /** 新しく読めるようになる人（gainedReaders） */
  gained: 'everyone' | ChosenPeople['readers'];
  check: ReturnType<typeof useWideningCheck>;
}) {
  const t = useTranslations('Visibility.widen');
  const { joinNames } = useNoteWords();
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
              <Link href={revisionPagePath(id, publishedRevision, 'full')} className={textLink}>
                {text}
              </Link>
            ),
          })}
        </li>
        {/* 全員に公開すると、前に公開していたときに見せた版も、変更履歴に戻る（中核の revisionAccess）。版ごとに見せたかは API が返さないので、あればと書く */}
        {gained === 'everyone' && publishedRevision > 1 && (
          <li>
            {t.rich('earlier', {
              a: (text) => (
                <Link href={`/notes/${encodeURIComponent(id)}/revisions`} className={textLink}>
                  {text}
                </Link>
              ),
            })}
          </li>
        )}
        {found.kind === 'loading' && <li>{t('loading')}</li>}
        {found.kind === 'loaded' && (
          <>
            {found.changed && (
              <li>
                {t.rich('changed', {
                  closed: publicationAudience(applied).closed,
                  a: (text) => (
                    <Link href={`/notes/${encodeURIComponent(id)}/edit`} className={textLink}>
                      {text}
                    </Link>
                  ),
                })}
              </li>
            )}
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
          </>
        )}
      </ul>
      {found.kind === 'failed' && (
        <SectionRetry pending={found.retrying === true} onRetry={() => void retry()}>
          {t(found.message)}
        </SectionRetry>
      )}
      {found.kind === 'loaded' && found.refused && (
        <Failure className="m-0">{t(found.refused)}</Failure>
      )}
    </>
  );
}
