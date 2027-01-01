/**
 * 通信が切れていて届かなかった失敗か。fetch と sendWithProgress（lib/upload-request.ts）は、届かないと TypeError にする。
 * API が断ったものは、送り直しても通らない。API の手前の中継のエラー（502 など）は、通信が戻った知らせが来ないので、人が再試行する
 */
export const unreached = (error: unknown): boolean => error instanceof TypeError;

/** 送っている 1 件の、通信が戻るのを待つ見張り */
export interface Reconnect {
  /** 届かなかった。通信が戻ったら送り直す。断られて送り直せなかったときは、送れるようになってからもう一度呼ぶ */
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
