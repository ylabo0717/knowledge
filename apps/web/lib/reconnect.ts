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
 * 送り始めたときに作る見張り。届かなかったと分かるのが、通信が戻ったあとになることもあるので、送っている間から見張り、
 * その場合は分かったときに again を呼ぶ。again は送っている最中にも呼ばれるので、失敗しているときだけ送り直し、
 * 送り直すときは次の見張りを作ってこれを止める
 */
export function watchReconnect(again: () => void): Reconnect {
  let back = false;
  const online = () => {
    back = true;
    again();
  };
  window.addEventListener('online', online);
  return {
    lost() {
      if (back) again();
    },
    stop() {
      window.removeEventListener('online', online);
    },
  };
}
