'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { XIcon } from '../../../components/ui/icons';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { focusStays } from '../../../lib/focus-stays';
import { latestOnly } from '../../../lib/latest-only';
import { type SuccessorChoice, saveSuccessor } from '../../../lib/successor';
import { useNoteWords } from '../../../lib/use-note-words';
import { Failure } from '../../failure-message';
import { NoteFinder } from '../../note-finder';
import { hint } from '../../styles';

/**
 * 持ち主が、「この情報は古い」としたノートに、代わりに読む新しいノートを選ぶ欄と、選んだものを外すボタン。
 * 選ぶとすぐ保存し、画面を読み直して知らせの中のリンクを合わせる
 */
export function SuccessorPicker({ id, successorId }: { id: string; successorId: string | null }) {
  const t = useTranslations('Successor');
  const { displayTitle } = useNoteWords();
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const [save] = useState(() =>
    latestOnly((choice: SuccessorChoice) => saveSuccessor(browserApi.notes, id, choice)),
  );
  const [result, setResult] = useState<{ done: string } | { error: string } | null>(null);

  const change = async (next: SuccessorChoice) => {
    const stays = focusStays();
    setResult(null);
    const saved = await save(next);
    // 待つ間に選び直したら、最後に選んだものの結果だけを出す。
    if (saved === undefined) return;
    switch (saved.kind) {
      case 'failed':
        setResult({ error: errorMessage(saved.error, t('failed')) });
        break;
      case 'republished':
        setResult({
          error: saved.preview
            ? t('republished', {
                title: displayTitle(saved.preview.title),
                excerpt: saved.preview.excerpt ?? '',
              })
            : t('republishedWithoutPreview'),
        });
        break;
      case 'chosen':
        setResult({ done: t('chosen', { title: displayTitle(saved.title) }) });
        break;
      case 'removed':
        setResult({ done: t('removed') });
        if (stays()) box.current?.querySelector('input')?.focus();
        break;
    }
    // 選び直す前のものや、応答だけが届かなかったものは、保存されていることがある。
    router.refresh();
  };

  return (
    <div ref={box} className="grid gap-2 print:hidden">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 grow">
          <NoteFinder
            label={t('label')}
            placeholder={t('placeholder')}
            excluded={new Set([id, successorId ?? id])}
            onChoose={change}
            confirmText={(title) => t('agent', { title })}
          />
        </div>
        {successorId !== null && (
          // Promise をボタンに返すと、削除を待つ間の二度押しを防げる。
          <Button onClick={() => change(successorId)} data-agent-confirm={t('agentRemove')}>
            <XIcon />
            {t('remove')}
          </Button>
        )}
      </div>
      <p className={`${hint} m-0`}>{t('guide')}</p>
      <p role="status" className="m-0 empty:hidden">
        {result && 'done' in result ? result.done : ''}
      </p>
      {result && 'error' in result && <Failure className="m-0">{result.error}</Failure>}
    </div>
  );
}
