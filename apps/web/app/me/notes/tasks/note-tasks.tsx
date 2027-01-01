'use client';

import { ORPCError } from '@orpc/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Checkbox } from '../../../../components/ui/checkbox';
import { browserApi, type OpenTasksNote } from '../../../../lib/api';
import { useApiErrorMessage } from '../../../../lib/api-error-message';
import {
  createTaskChecks,
  TaskChanged,
  type TaskChecksState,
  type TaskStore,
} from '../../../../lib/task-checks';
import { CornerAlert } from '../../../corner-alert';
import { hint, textLink, touchTarget } from '../../../styles';

const storeOf = (id: string): TaskStore => ({
  read: () => browserApi.notes.getDraft({ id }),
  write: async ({ version, markdown }) => {
    try {
      return await browserApi.notes.update({
        params: { id },
        headers: { 'if-match': `"${version}"` },
        body: { markdown },
      });
    } catch (error) {
      if (error instanceof ORPCError && error.code === 'CONFLICT') throw new TaskChanged();
      throw error;
    }
  },
});

/**
 * 1 つのノートの未完了タスク。書けるノートでは、チェックを付けるとその場で下書きの [ ] を [x] に替え、外すと元に戻す。
 * 完了にしたものも、読み直すまでは取り消せるよう残す。読むだけのノートでは、文だけを出す。
 * 一覧を読んだあとに本文が変わっていたら、何も書かずに一覧を読み直す
 */
export function NoteTasks(props: TaskListProps) {
  const t = useTranslations('Tasks');
  const errorMessage = useApiErrorMessage();
  const [failure, setFailure] = useState<unknown>(null);
  return (
    <>
      {/* 読み直して中身が替わっても、替わったわけの知らせは残す */}
      <TaskList key={props.version} {...props} onFailure={setFailure} />
      {failure !== null && (
        <CornerAlert onDismiss={() => setFailure(null)}>
          {failure instanceof TaskChanged ? t('changed') : errorMessage(failure, t('failed'))}
        </CornerAlert>
      )}
    </>
  );
}

interface TaskListProps extends Pick<OpenTasksNote, 'id' | 'version' | 'published' | 'moreTasks'> {
  tasks: NonNullable<OpenTasksNote['taskDetails']>;
  /** ノートを開くパス */
  path: string;
}

function TaskList({
  id,
  version,
  published,
  tasks,
  moreTasks,
  path,
  onFailure,
}: TaskListProps & { onFailure: (failure: unknown) => void }) {
  const t = useTranslations('Tasks');
  const router = useRouter();
  const [state, setState] = useState<TaskChecksState>({
    done: new Set(),
    version: version ?? 0,
    sending: false,
    failure: null,
  });
  const [checks] = useState(() =>
    createTaskChecks({
      version: version ?? 0,
      lines: tasks.map(({ line }) => line),
      store: storeOf(id),
      onChange: (next) => {
        setState(next);
        onFailure(next.failure);
        if (next.failure instanceof TaskChanged) router.refresh();
      },
    }),
  );
  const { done, sending } = state;
  const writable = version !== null;
  return (
    <>
      <details open>
        <summary className="text-meta">
          {t(moreTasks ? 'countOver' : 'count', { count: tasks.length - done.size })}
        </summary>
        <ul className={`mt-1 mb-0 grid gap-1 ${writable ? 'list-none pl-0' : 'list-disc pl-5'}`}>
          {tasks.map(({ line, text, heading, parent, continuation, quoted }) => (
            <li key={line} className={writable ? 'flex items-start gap-1' : 'wrap-anywhere'}>
              {writable && (
                <span
                  className={
                    quoted || heading || parent
                      ? 'mt-6.5 pointer-coarse:mt-5'
                      : 'pointer-coarse:-mt-1.5'
                  }
                >
                  <Checkbox
                    checked={done.has(line)}
                    onCheckedChange={(next) => checks.set(line, next)}
                  >
                    {/* 名前は読み上げにだけ出し、指で押しやすい広さを取る */}
                    <span className="inline-block h-6 pointer-coarse:h-10 pointer-coarse:w-5">
                      <span className="sr-only">{t('complete', { text })}</span>
                    </span>
                  </Checkbox>
                </span>
              )}
              <Link
                className={`block min-w-0 wrap-anywhere ${touchTarget} ${done.has(line) ? 'text-muted' : ''}`}
                href={writable ? `${path}#task-${state.version}-${line}` : path}
              >
                {(quoted || heading || parent) && (
                  <span className="block text-meta text-muted">
                    {[quoted && t('quoted'), heading, parent].filter(Boolean).join(' / ')}
                  </span>
                )}
                {done.has(line) ? <s>{text}</s> : text}{' '}
                {continuation && (
                  <span className="block">{t('continuation', { text: continuation })}</span>
                )}
                {writable && (
                  <span className="text-meta whitespace-nowrap text-muted">
                    {t('line', { line })}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </details>
      <div role="status">
        {published && done.size > 0 && !sending && (
          <p className={`mb-0 ${hint}`}>
            {t.rich('unpublished', {
              a: (text) => (
                <Link href={path} className={textLink}>
                  {text}
                </Link>
              ),
            })}
          </p>
        )}
      </div>
    </>
  );
}
