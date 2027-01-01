/** 1 回に送れるコメントの数（POST /notifications/read の commentIds の上限） */
const MAX_IDS = 100;

/**
 * 画面に出たコメントの通知を既読にする。出たばかりのものは、スクロールで通り過ぎただけかもしれないので、しばらく見え続けてから送る。
 * 送るのは 1 つずつで、送っている間に見たものは次にまとめる。送れなければ、次に何かを見たときに一緒に送り直す。
 * read は送れたかを返し、afterVisible はしばらく見えたら onReached を呼ぶ（返す関数でやめる）
 */
export function createSeenComments(
  read: (commentIds: string[]) => Promise<boolean>,
  afterVisible: (onReached: () => void) => () => void,
) {
  /** 見え始めたコメントと、数えるのをやめる関数 */
  const waiting = new Map<string, () => void>();
  const unsent = new Set<string>();
  const sent = new Set<string>();
  let sending = false;
  const send = async (): Promise<void> => {
    const ids = [...unsent].slice(0, MAX_IDS);
    if (sending || ids.length === 0) return;
    sending = true;
    const done = await read(ids);
    sending = false;
    if (!done) return;
    for (const id of ids) {
      unsent.delete(id);
      sent.add(id);
    }
    return send();
  };
  return {
    /** 一緒に見え始めたコメント */
    show(ids: string[]) {
      const fresh = new Set(ids.filter((id) => !sent.has(id) && !waiting.has(id)));
      if (fresh.size === 0) return;
      const cancel = afterVisible(() => {
        for (const id of fresh) {
          waiting.delete(id);
          // 送っている間に隠れてまた見え、数えている間に届いていることがある
          if (!sent.has(id)) unsent.add(id);
        }
        void send();
      });
      for (const id of fresh) {
        waiting.set(id, () => {
          fresh.delete(id);
          if (fresh.size === 0) cancel();
        });
      }
    },
    hide(id: string) {
      waiting.get(id)?.();
      waiting.delete(id);
    },
  };
}
