import { READ_COMMENTS_MAX } from '@knowledge/contract';

/**
 * 画面に出たコメントの通知を既読にする。出たばかりのものは、スクロールで通り過ぎただけかもしれないので、しばらく見え続けてから送る。
 * 送るのは 1 つずつで、送っている間に見たものは次にまとめる。送れなければ、次に何かを見たときに一緒に送り直す。
 * コメントは、呼ぶ側が決めた key で見分ける。read は送れたかを返し、afterVisible はしばらく見えたら onReached を呼ぶ（返す関数でやめる）
 */
export function createSeenComments(
  read: (keys: string[]) => Promise<boolean>,
  afterVisible: (onReached: () => void) => () => void,
) {
  /** 見え始めたコメントと、数えるのをやめる関数 */
  const waiting = new Map<string, () => void>();
  /** しばらく見え続けたコメント。届いたら sent にも入れる */
  const seen = new Set<string>();
  const sent = new Set<string>();
  let sending = false;
  const send = async (): Promise<void> => {
    const ids = [...seen].filter((id) => !sent.has(id)).slice(0, READ_COMMENTS_MAX);
    if (sending || ids.length === 0) return;
    sending = true;
    const done = await read(ids);
    sending = false;
    if (!done) return;
    for (const id of ids) sent.add(id);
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
          seen.add(id);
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
