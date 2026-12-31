import { ORPCError } from '@orpc/client';
import type { ApiClient, SearchResult } from './api';
import { latestOnly } from './latest-only';

type SuccessorChoice =
  string | (Pick<SearchResult, 'id' | 'revision'> & { expectedSuccessorId: string | null });

/** 表示中の案内先と、差し替えるときは検索で見た候補の版も送る。 */
export async function saveSuccessor(
  api: Pick<ApiClient['notes'], 'changeStatus' | 'linkPreviews'>,
  id: string,
  choice: SuccessorChoice,
) {
  try {
    const saved = await api.changeStatus(
      typeof choice === 'string'
        ? { id, successorId: null, expectedSuccessorId: choice }
        : {
            id,
            successorId: choice.id,
            successorRevision: choice.revision,
            expectedSuccessorId: choice.expectedSuccessorId,
          },
    );
    // 別の画面で印を外していたら何も変わらず、読み直すと選ぶ欄ごと消える。
    if (saved.status === 'normal') return { kind: 'unmarked' } as const;
    return saved.successor
      ? ({ kind: 'chosen', id: saved.successor.id, title: saved.successor.title } as const)
      : ({ kind: 'removed' } as const);
  } catch (error) {
    if (
      typeof choice !== 'string' &&
      error instanceof ORPCError &&
      error.code === 'SUCCESSOR_CHANGED'
    ) {
      if (error.data?.reason === 'link') return { kind: 'replaced', error } as const;
      // 抜粋は選び直すための補足。読み込めなくても、更新されて保存しなかったことは伝える。
      const preview = await api.linkPreviews({ ids: [choice.id] }).then(
        ({ notes }) => notes[0],
        () => undefined,
      );
      return { kind: 'republished', preview } as const;
    }
    return { kind: 'failed', error } as const;
  }
}

/** 保存を待っている間に選び直したときだけ、直前に自分で保存できた案内先を引き継ぐ。 */
export function successorQueue(api: Parameters<typeof saveSuccessor>[0], id: string) {
  let previous: string | null | undefined;
  const send = latestOnly(async (choice: SuccessorChoice) => {
    const next =
      typeof choice === 'string' || previous === undefined
        ? choice
        : { ...choice, expectedSuccessorId: previous };
    const result = await saveSuccessor(api, id, next);
    previous = result.kind === 'chosen' ? result.id : result.kind === 'removed' ? null : undefined;
    return result;
  });
  return async (choice: SuccessorChoice) => {
    const latest = await send(choice);
    if (latest !== undefined) previous = undefined;
    return latest;
  };
}
