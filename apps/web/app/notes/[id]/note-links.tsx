'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { bookNotePath } from '../../../lib/books';
import { revisionPagePath } from '../../../lib/revision-display';
import { alert } from '../../styles';
import { useCopyLink } from '../../use-copy-link';

export function CopyBookPosition({ bookId, id }: { bookId: string; id: string }) {
  const t = useTranslations('BookNav');
  const feedback = useTranslations('HeadingLinks');
  const { result, copy } = useCopyLink(bookNotePath(bookId, id));
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 text-meta print:hidden">
      <Button size="small" onClick={copy}>
        {t('copyPosition')}
      </Button>
      <span role="status" className="empty:hidden">
        {result?.copied && feedback('copied')}
      </span>
      {result?.copied === false && (
        <p role="alert" className={alert}>
          {feedback('failed')} <span className="block select-all wrap-anywhere">{result.url}</span>
        </p>
      )}
    </div>
  );
}

/** 表示中の原文を指すため、版はコピー時に取り直さず、画面に出した本文から受け取る。 */
export function NoteLinks({ id, revision }: { id: string; revision: number }) {
  const t = useTranslations('Like');
  const feedback = useTranslations('HeadingLinks');
  const latest = useCopyLink(`/notes/${encodeURIComponent(id)}`);
  const full = useCopyLink(revisionPagePath(id, revision, 'full'));
  const [last, setLast] = useState<'latest' | 'full'>();
  const result = last === 'full' ? full.result : latest.result;
  return (
    <>
      <Button
        onClick={() => {
          setLast('latest');
          return latest.copy();
        }}
      >
        {t('copyLatest')}
      </Button>
      <Button
        onClick={() => {
          setLast('full');
          return full.copy();
        }}
      >
        {t('copyFull', { revision })}
      </Button>
      <span role="status" className="empty:hidden">
        {result?.copied && feedback('copied')}
      </span>
      {result?.copied === false && (
        <p role="alert" className={alert}>
          {feedback('failed')} <span className="block select-all wrap-anywhere">{result.url}</span>
        </p>
      )}
    </>
  );
}
