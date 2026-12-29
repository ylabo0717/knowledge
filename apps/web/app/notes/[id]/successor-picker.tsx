'use client';

import { ORPCError } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { XIcon } from '../../../components/ui/icons';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { focusStays } from '../../../lib/focus-stays';
import { latestOnly } from '../../../lib/latest-only';
import { type SuccessorChoice, successorRequest } from '../../../lib/successor';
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
    latestOnly(async (choice: SuccessorChoice) => {
      try {
        return await browserApi.notes.changeStatus(successorRequest(id, choice));
      } catch (error) {
        if (
          typeof choice !== 'string' &&
          error instanceof ORPCError &&
          error.code === 'SUCCESSOR_CHANGED'
        ) {
          const { notes } = await browserApi.notes.linkPreviews({ ids: [choice.id] });
          if (notes[0]) return { preview: notes[0] };
        }
        return { error };
      }
    }),
  );
  const [result, setResult] = useState<{ done: string } | { error: string } | null>(null);

  const change = async (next: SuccessorChoice) => {
    const stays = focusStays();
    setResult(null);
    try {
      const saved = await save(next);
      // 待つ間に選び直したら、最後に選んだものの結果だけを出す
      if (saved === undefined) return;
      // ほかの画面で印を外していたら何も変わらず、読み直すとこの欄ごと消える
      if ('error' in saved) throw saved.error;
      if ('preview' in saved) {
        setResult({
          error: t('republished', {
            title: displayTitle(saved.preview.title),
            excerpt: saved.preview.excerpt ?? '',
          }),
        });
      } else if (saved.status === 'outdated') {
        const { successor } = saved;
        setResult({
          done: successor ? t('chosen', { title: displayTitle(successor.title) }) : t('removed'),
        });
      }
      // 外すボタンは消えるので、フォーカスを欄に移す
      if (typeof next === 'string' && stays()) box.current?.querySelector('input')?.focus();
      router.refresh();
    } catch (e) {
      setResult({ error: errorMessage(e, t('failed')) });
      // 選び直す前のものや、応答だけが届かなかったものは、保存されていることがある
      router.refresh();
    }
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
