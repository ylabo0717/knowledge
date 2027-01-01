/**
 * 通信が切れていて届かなかった失敗か。fetch と sendWithProgress（lib/upload-request.ts）は、届かないと TypeError にする。
 * API が断ったものは、送り直しても通らない。API の手前の中継のエラー（502 など）は、通信が戻った知らせが来ないので、人が再試行する
 */
export const unreached = (error: unknown): boolean => error instanceof TypeError;

/** 送っている 1 件の、通信が戻るのを待つ見張り */
export interface Reconnect {
  /** もう通信が戻っていれば送り直す。届かなかったと分かったときと、送れるようになったときに呼ぶ */
  catchUp(): void;
  /** 見張りを外す。そのあと通信が戻っても分からないので、次の catchUp では、戻ったものとして送り直す */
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
    catchUp() {
      if (back) again();
    },
    stop() {
      back = true;
      window.removeEventListener('online', online);
    },
  };
}
