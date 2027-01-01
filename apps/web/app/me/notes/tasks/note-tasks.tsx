'use client';

import { ORPCError } from '@orpc/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Checkbox } from '../../../../components/ui/checkbox';
import { browserApi, type OpenTasksNote } from '../../../../lib/api';
import { useApiErrorMessage } from '../../../../lib/api-error-message';
import { rememberWrite } from '../../../../lib/own-writes';
import {
  createTaskChecks,
  TaskChanged,
  type TaskChecksState,
  TaskRefused,
  type TaskStore,
  TaskUnsure,
} from '../../../../lib/task-checks';
import { CornerAlert } from '../../../corner-alert';
import { hint, textLink, touchTarget } from '../../../styles';

/** onScreen は、この一覧が出ているか。出ている間は、保存しても一覧を読み直さず、完了にしたものを取り消せるよう残す */
const storeOf = (id: string, onScreen: () => boolean): TaskStore => ({
  read: () => browserApi.notes.getDraft({ id }),
  write: async ({ version, markdown }) => {
    try {
      const saved = await browserApi.notes.update({
        params: { id },
        headers: { 'if-match': `"${version}"` },
        body: { markdown },
      });
      rememberWrite(onScreen());
      return saved;
    } catch (error) {
      // 応答だけが届かず、保存できているかもしれないとき
      if (!(error instanceof ORPCError) || error.status >= 500) {
        rememberWrite(onScreen());
        throw error;
      }
      throw error.code === 'CONFLICT'
        ? new TaskChanged()
        : new TaskRefused(undefined, { cause: error });
    }
  },
});

/**
 * 1 つのノートの未完了タスク。書けるノートでは、チェックを付けるとその場で下書きの [ ] を [x] に替え、外すと元に戻す。
 * 完了にしたものも、読み直すまでは取り消せるよう残す。読むだけのノートでは、文だけを出す。
 * 一覧を読んだあとに本文が変わっていたら、何も書かずに一覧を読み直す。
 * 保存は書く画面の自動保存と同じ口なので、押した人の編集中になり、ほかの共同編集者はしばらく、引き継がないと書けない。
 * 1 件だけでも下書きを変えるので、書く画面で 1 文字直したときと同じにする（編集中にしないと、続けて書く人の版に混ざる）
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
          {failure instanceof TaskChanged
            ? t('changed')
            : failure instanceof TaskUnsure
              ? t('unsure')
              : errorMessage(failure instanceof TaskRefused ? failure.cause : failure, t('failed'))}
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
  const [state, setState] = useState<Omit<TaskChecksState, 'failure'>>({
    done: new Set(),
    version: version ?? 0,
    sending: false,
  });
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);
  const [checks] = useState(() =>
    createTaskChecks({
      version: version ?? 0,
      lines: tasks.map(({ line }) => line),
      store: storeOf(id, () => onScreen.current),
      onChange: (next) => {
        setState(next);
        onFailure(next.failure);
        if (
          next.failure instanceof TaskChanged ||
          (next.failure instanceof TaskUnsure && next.failure.rewritten)
        ) {
          router.refresh();
        }
      },
    }),
  );
  const { done, sending } = state;
  const writable = version !== null;
  return (
    <>
      <details open>
        <summary className="text-meta">
          {moreTasks
            ? t('countOver', { count: tasks.length })
            : t('count', { count: tasks.length - done.size })}
        </summary>
        <ul className={`mt-1 mb-0 grid gap-1 ${writable ? 'list-none pl-0' : 'list-disc pl-5'}`}>
          {tasks.map(({ line, text, heading, parent, continuation, quoted }) => {
            const place = [quoted && t('quoted'), heading, parent].filter(Boolean).join(' / ');
            const checked = done.has(line);
            return (
              <li key={line} className={writable ? 'flex items-start gap-1' : 'wrap-anywhere'}>
                {writable && (
                  <span className={place ? 'mt-6.5 pointer-coarse:mt-5' : 'pointer-coarse:-mt-1.5'}>
                    <Checkbox checked={checked} onCheckedChange={(next) => checks.set(line, next)}>
                      {/* 名前は読み上げにだけ出し、指で押しやすい広さを取る */}
                      <span className="inline-block h-6 pointer-coarse:h-10 pointer-coarse:w-5">
                        <span className="sr-only">{t('complete', { text })}</span>
                      </span>
                    </Checkbox>
                  </span>
                )}
                <Link
                  className={`block min-w-0 wrap-anywhere ${touchTarget} ${checked ? 'text-muted' : ''}`}
                  href={writable ? `${path}#task-${state.version}-${line}` : path}
                >
                  {place && <span className="block text-meta text-muted">{place}</span>}
                  {checked ? <s>{text}</s> : text}{' '}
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
            );
          })}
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
