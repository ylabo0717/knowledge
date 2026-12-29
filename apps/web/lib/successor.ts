import { ORPCError } from '@orpc/client';
import type { ApiClient, SearchResult } from './api';

export type SuccessorChoice = string | Pick<SearchResult, 'id' | 'revision'>;

/** 外すときは表示中のID、選ぶときは検索で見た候補を渡す。 */
export async function saveSuccessor(
  api: Pick<ApiClient['notes'], 'changeStatus' | 'linkPreviews'>,
  id: string,
  choice: SuccessorChoice,
) {
  try {
    const saved = await api.changeStatus(
      typeof choice === 'string'
        ? { id, successorId: null, expectedSuccessorId: choice }
        : { id, successorId: choice.id, successorRevision: choice.revision },
    );
    // 別の画面で印を外していたら何も変わらず、読み直すと選ぶ欄ごと消える。
    if (saved.status === 'normal') return { kind: 'unmarked' } as const;
    return saved.successor
      ? ({ kind: 'chosen', title: saved.successor.title } as const)
      : ({ kind: 'removed' } as const);
  } catch (error) {
    if (
      typeof choice !== 'string' &&
      error instanceof ORPCError &&
      error.code === 'SUCCESSOR_CHANGED'
    ) {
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
