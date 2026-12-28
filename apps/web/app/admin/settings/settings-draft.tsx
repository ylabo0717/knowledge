'use client';

import {
  createContext,
  type Dispatch,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useReducer,
} from 'react';
import { useReopened } from '../../../lib/server-value';
import { useConfirmLeave } from '../../../lib/use-confirm-leave';

type Action = 'edited' | 'clean' | 'discard';
const Draft = createContext<Dispatch<Action> | null>(null);

/** 戻る操作で隠れたフォームは、書きかけのときだけリンクで開き直しても残す。
 * フォームと一緒に保存前の比較元も残し、ほかの管理者の変更を知らずに上書きしない。
 * 別の人で開いたら親で key を替え、原稿はブラウザーの保存領域には書かない。 */
export function SettingsDraft({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(
    (state: { changed: boolean; version: number }, action: Action) =>
      action === 'discard'
        ? { changed: false, version: state.version + 1 }
        : { ...state, changed: action === 'edited' },
    { changed: false, version: 0 },
  );
  useReopened(() => {
    if (!state.changed) dispatch('discard');
  });
  return (
    <Draft key={state.version} value={dispatch}>
      {children}
    </Draft>
  );
}

export function useDraftLeave(changed: boolean, message: string) {
  const dispatch = useContext(Draft);
  useLayoutEffect(() => {
    dispatch?.(changed ? 'edited' : 'clean');
  }, [changed, dispatch]);
  useConfirmLeave(
    () => (changed ? message : null),
    () => dispatch?.('discard'),
  );
}
