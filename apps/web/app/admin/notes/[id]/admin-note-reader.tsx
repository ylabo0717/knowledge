'use client';

import { isDefinedError, safe } from '@orpc/client';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../../../components/ui/button';
import { EyeIcon } from '../../../../components/ui/icons';
import { browserApi, type Note } from '../../../../lib/api';
import { useApiErrorMessage } from '../../../../lib/api-error-message';
import { bodyLang, fillBodyWords } from '../../../../lib/body-words';
import { userPath } from '../../../../lib/note-display';
import { useFocusWhenGone } from '../../../../lib/use-focus-when-gone';
import { useNoteWords } from '../../../../lib/use-note-words';
import { Failure } from '../../../failure-message';
import { noteMeta } from '../../../styles';

/** 読んだノートの題の id */
const TITLE_ID = 'admin-note-title';

/** 「読む」を押してから、管理者としてノートを取って出す */
export function AdminNoteReader({ id }: { id: string }) {
  const t = useTranslations('AdminNoteReader');
  const { displayTitle, formatDateTime } = useNoteWords();
  const [note, setNote] = useState<Note | null>(null);
  const words = useTranslations('BodyWords');
  const locale = useLocale();

  if (note === null) return <ReadButton id={id} onRead={setNote} />;
  return (
    <article>
      <h2 id={TITLE_ID} tabIndex={-1}>
        {displayTitle(note.title)}
      </h2>
      <p className={noteMeta}>
        <Link href={userPath(note.author.handle)}>{note.author.displayName}</Link>
        <span>{t(`visibility.${note.visibility}`)}</span>
        <time dateTime={note.updatedAt}>{formatDateTime(note.updatedAt)}</time>
      </p>
      <div
        className="note-body"
        lang={bodyLang(note.html ?? '')}
        // API が公開時に Markdown から変換し、rehype-sanitize で無害化した HTML。画面ではそのまま出す
        // biome-ignore lint/security/noDangerouslySetInnerHtml: 無害化は API の公開時に済んでいる
        dangerouslySetInnerHTML={{ __html: fillBodyWords(note.html ?? '', words, locale) }}
      />
    </article>
  );
}

/** 「読む」のボタン。押す操作は AI エージェントからなら人に確かめる。読むと本文に替わるので、フォーカスを題へ移す */
function ReadButton({ id, onRead }: { id: string; onRead: (note: Note) => void }) {
  const t = useTranslations('AdminNoteReader');
  const errorMessage = useApiErrorMessage();
  const [error, setError] = useState<string | null>(null);
  const gone = useFocusWhenGone(TITLE_ID);

  async function read() {
    setError(null);
    const result = await safe(browserApi.admin.notes.get({ id }));
    if (result.error !== null) {
      setError(
        isDefinedError(result.error) && result.error.code === 'NOT_FOUND'
          ? t('notFound')
          : errorMessage(result.error, t('failed')),
      );
      return;
    }
    gone();
    onRead(result.data);
  }

  return (
    <>
      <Button tone="danger" onClick={read} data-agent-confirm={t('confirm')}>
        <EyeIcon />
        {t('read')}
      </Button>
      {error && <Failure>{error}</Failure>}
    </>
  );
}
