'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../components/ui/button';
import { CopyIcon } from '../../components/ui/icons';
import { Textarea } from '../../components/ui/textarea';
import { type Draft, draftText } from '../../lib/autosave';
import { useNoteWords } from '../../lib/use-note-words';

/**
 * 「手元の原稿をコピー」。題・タグ・本文をクリップボードに写す。写せなければ（権限がない・安全でない接続など）、
 * 同じ文を欄に出して手で選ばせる。どちらでも画面の原稿はそのまま
 */
export function CopyDraft({ draft }: { draft: Draft }) {
  const t = useTranslations('Editor');
  const words = useNoteWords();
  const [result, setResult] = useState<
    { kind: 'copied' } | { kind: 'failed'; text: string } | null
  >(null);
  async function copy() {
    const text = draftText(draft, t, words);
    try {
      await navigator.clipboard.writeText(text);
      setResult({ kind: 'copied' });
    } catch {
      setResult({ kind: 'failed', text });
    }
  }
  return (
    <>
      <Button onClick={copy}>
        <CopyIcon />
        {t('copyDraft')}
      </Button>
      {result?.kind === 'copied' && (
        <p role="status" className="m-0 self-center">
          {t('copied')}
        </p>
      )}
      {result?.kind === 'failed' && (
        <div className="basis-full">
          <p className="mt-0 mb-1">{t('copyFailed')}</p>
          <Textarea
            readOnly
            aria-label={t('yourText')}
            rows={8}
            value={result.text}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
    </>
  );
}
