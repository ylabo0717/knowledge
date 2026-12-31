'use client';

import { safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { bodyLang } from '../../../lib/body-words';
import { useBodyWords } from '../../../lib/use-body-words';
import { BodyHtml } from '../../body-html';
import { Failure } from '../../failure-message';
import { renderPreview, type Shown } from '../render-preview';
import { UnavailableFiles } from '../unavailable-files';

type Props = { id: string; pageTitle: string };

export function DraftPreview({ id, pageTitle }: Props) {
  const t = useTranslations('DraftPreview');
  const [open, setOpen] = useState(false);
  return (
    <details
      className="my-3 rounded-control border border-border p-3 print:hidden"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="w-fit font-semibold">{t('read')}</summary>
      {open && <DraftBody key={id} id={id} pageTitle={pageTitle} />}
    </details>
  );
}

function DraftBody({ id, pageTitle }: Props) {
  const t = useTranslations('DraftPreview');
  const body = useTranslations('BodyEditor');
  const words = useBodyWords();
  const errorMessage = useApiErrorMessage();
  const [result, setResult] = useState<
    { title: string; preview: Shown } | { error: string } | null
  >(null);
  useEffect(() => {
    let current = true;
    async function load() {
      const draft = await safe(browserApi.notes.getDraft({ id }));
      if (!current) return;
      if (draft.error !== null) {
        setResult({ error: errorMessage(draft.error, t('failed')) });
        return;
      }
      const { title, markdown } = draft.data;
      const preview = await renderPreview(markdown, words, body, errorMessage, {
        idPrefix: 'draft-',
        sourceId: id,
      });
      if (current)
        setResult(
          preview.kind === 'shown' ? { title, preview: preview.value } : { error: preview.message },
        );
    }
    void load();
    return () => {
      current = false;
    };
  }, [id, words, body, t, errorMessage]);
  if (!result) return <p role="status">{body('creatingPreview')}</p>;
  if ('error' in result) return <Failure>{result.error}</Failure>;
  const { preview, title } = result;
  return (
    <>
      {title !== pageTitle && (
        <h2 className="mt-3 wrap-anywhere">{words.note.displayTitle(title)}</h2>
      )}
      <UnavailableFiles files={preview.unavailable} />
      {preview.converted.trim() ? (
        <BodyHtml className="note-body" lang={bodyLang(preview.converted)} html={preview.html} />
      ) : (
        <p>{t('empty')}</p>
      )}
    </>
  );
}
