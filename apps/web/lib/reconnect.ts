import { ORPCError } from '@orpc/client';

/** 通信が届かなかった失敗か。API が断ったもの（大きすぎる、形式が違うなど）は、同じものを送り直しても通らない */
export const unreached = (error: unknown): boolean => !(error instanceof ORPCError);

/** 送っている 1 件の、通信が戻るのを待つ見張り */
export interface Reconnect {
  /** 届かなかった。通信が戻ったら送り直す */
  lost(): void;
  /** もう送り直さない */
  stop(): void;
}

/**
 * 送り始めたときに作る見張り。届かなかったと分かるのが、通信が戻ったあとになることもあるので、送っている間から見張る。
 * その場合はすぐに again を呼ぶ。again で送り直すときは、次の見張りを作ってこれを止める
 */
export function watchReconnect(again: () => void): Reconnect {
  let back = false;
  let waiting = false;
  const online = () => {
    back = true;
    if (waiting) again();
  };
  window.addEventListener('online', online);
  return {
    lost() {
      waiting = true;
      if (back) again();
    },
    stop() {
      window.removeEventListener('online', online);
    },
  };
}
