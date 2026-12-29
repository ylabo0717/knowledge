import type { SearchResult } from './api';

export type SuccessorChoice = string | Pick<SearchResult, 'id' | 'revision'>;

/** 外すときは表示中のID、選ぶときは検索で見た候補を渡す。 */
export function successorRequest(id: string, choice: SuccessorChoice) {
  return typeof choice === 'string'
    ? { id, successorId: null, expectedSuccessorId: choice }
    : { id, successorId: choice.id, successorRevision: choice.revision };
}
