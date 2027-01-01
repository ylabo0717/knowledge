/** まとめて既読にする要求と、それを戻す要求 */
export interface ReadBatchApi {
  /** through までに公開した未読を batchId で既読にし、その数を返す。同じ batchId で送り直しても、初めに既読にした分を含めて数える */
  mark(batchId: string, through: string): Promise<number>;
  undo(batchId: string): Promise<void>;
}

/** 一覧の上に出すもの。done は既読にした数と、元に戻すときに送る batchId。failed は済まなかった操作とわけ */
export interface ReadAllState {
  sending: boolean;
  result: { kind: 'done'; batchId: string; count: number } | { kind: 'undone' } | null;
  failed: { action: 'mark' | 'undo'; error: unknown } | null;
}

export const nothingSent: ReadAllState = { sending: false, result: null, failed: null };

/**
 * 未読をまとめて既読にし、元に戻す操作。済んだことは、API が答えてから伝える。済めば true を返す。
 * 済むと押したボタンが消えるので、消える前にすること（フォーカスの移し先を決める）は、画面を変える直前に呼ぶ beforeShown で行う
 * 応答が届かなかった既読は、済んでいたかもしれない。同じ batchId で送り直し、初めに既読にした分まで元に戻せるようにする
 */
export function createReadAll(
  api: ReadBatchApi,
  newBatchId: () => string,
  show: (state: ReadAllState) => void,
) {
  let state = nothingSent;
  /** 答えが届いていない既読の batchId */
  let unanswered: string | undefined;
  const update = (next: Partial<ReadAllState>) => {
    state = { ...state, ...next };
    show(state);
  };
  const send = async (
    action: 'mark' | 'undo',
    beforeShown: () => void,
    request: () => Promise<ReadAllState['result']>,
  ) => {
    if (state.sending) return false;
    update({ sending: true, failed: null });
    try {
      const result = await request();
      beforeShown();
      update({ sending: false, result });
      return true;
    } catch (error) {
      update({ sending: false, failed: { action, error } });
      return false;
    }
  };
  return {
    markAll: (through: string, beforeShown: () => void) =>
      send('mark', beforeShown, async () => {
        unanswered ??= newBatchId();
        const batchId = unanswered;
        const count = await api.mark(batchId, through);
        unanswered = undefined;
        return { kind: 'done', batchId, count };
      }),
    undo: (batchId: string, beforeShown: () => void) =>
      send('undo', beforeShown, async () => {
        await api.undo(batchId);
        return { kind: 'undone' };
      }),
  };
}
