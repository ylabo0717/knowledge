/** このタブでゴミ箱へ移したノート。値は、分かっている限りでいまもゴミ箱にあるか（元に戻すか完全に削除したら false） */
const trashed = new Map<string, boolean>();

/** ノートをゴミ箱へ移した */
export const rememberTrashed = (id: string): void => void trashed.set(id, true);

/** ノートを元に戻したか、完全に削除した。移したことは忘れない（wasTrashed）ので、残っている画面はいまの状態に読み直せる */
export function rememberLeftTrash(id: string): void {
  if (trashed.has(id)) trashed.set(id, false);
}

/** このタブでゴミ箱へ移したことがあるか。残っている画面の中身が古いかもしれないので、使う側は読み直す */
export const wasTrashed = (id: string): boolean => trashed.has(id);

/** pathname が、このタブでゴミ箱へ移し、まだ戻しても消してもいないノートの画面（読む・書く・履歴）か */
export function showsTrashedNote(pathname: string): boolean {
  const id = /^\/notes\/([^/]+)/.exec(pathname)?.[1];
  return id !== undefined && trashed.get(id) === true;
}
