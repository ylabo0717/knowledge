'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { XIcon } from '../../../components/ui/icons';
import { browserApi, type SearchResult } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { focusStays } from '../../../lib/focus-stays';
import { latestOnly } from '../../../lib/latest-only';
import { type SuccessorChoice, saveSuccessor } from '../../../lib/successor';
import { useNoteWords } from '../../../lib/use-note-words';
import { Failure } from '../../failure-message';
import { NoteFinder, numberedTitle, SelectionLink } from '../../note-finder';
import { hint } from '../../styles';

/**
 * 持ち主が、「この情報は古い」としたノートに、代わりに読む新しいノートを選ぶ欄と、選んだものを外すボタン。
 * 候補を確認してリンクを確定すると保存し、画面を読み直して知らせの中のリンクを合わせる
 */
export function SuccessorPicker({ id, successorId }: { id: string; successorId: string | null }) {
  const t = useTranslations('Successor');
  const { displayTitle, authorName } = useNoteWords();
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const [save] = useState(() =>
    latestOnly((choice: SuccessorChoice) => saveSuccessor(browserApi.notes, id, choice)),
  );
  const [candidate, setCandidate] = useState<SearchResult | 'saving' | null>(null);
  const [result, setResult] = useState<{ done: string } | { error: string } | null>(null);

  const change = async (next: SearchResult | string) => {
    if (typeof next !== 'string') box.current?.querySelector('input')?.focus();
    setCandidate('saving');
    const stays = focusStays();
    setResult(null);
    const saved = await save(
      typeof next === 'string'
        ? next
        : { id: next.id, revision: next.revision, expectedSuccessorId: successorId },
    );
    // 待つ間に選び直したら、最後に選んだものの結果だけを出す。
    if (saved === undefined) return;
    // 案内先が変わったときや通信が切れたときは同じ候補で試せるようにする。待つ間に選び直した候補は上書きしない。
    const retry =
      typeof next !== 'string' &&
      (saved.kind === 'replaced' || (saved.kind === 'failed' && saved.error instanceof TypeError));
    setCandidate((current) => (current === 'saving' ? (retry ? next : null) : current));
    switch (saved.kind) {
      case 'replaced':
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
            onChoose={(note) => {
              setResult(null);
              setCandidate(note);
            }}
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
      {candidate && candidate !== 'saving' && (
        <div className="grid min-w-0 gap-2 wrap-anywhere">
          <p className="m-0">
            <SelectionLink note={candidate} title={numberedTitle(candidate, displayTitle)} />{' '}
            {authorName(candidate.author)}
          </p>
          <p className="m-0 text-meta">{candidate.excerpt}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => change(candidate)}
              data-agent-confirm={t('agent', { title: numberedTitle(candidate, displayTitle) })}
            >
              {t('apply')}
            </Button>
            <Button
              onClick={() => {
                setCandidate(null);
                box.current?.querySelector('input')?.focus();
              }}
            >
              {t('cancel')}
            </Button>
          </div>
        </div>
      )}
      <p role="status" className="m-0 empty:hidden">
        {result && 'done' in result ? result.done : ''}
      </p>
      {result && 'error' in result && <Failure className="m-0">{result.error}</Failure>}
    </div>
  );
}
