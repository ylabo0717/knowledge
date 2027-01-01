/**
 * 通信が切れていて届かなかった失敗か。fetch と sendWithProgress（lib/upload-request.ts）は、届かないと TypeError にする。
 * API が断ったものは、送り直しても通らない。API の手前の中継のエラー（502 など）は、通信が戻った知らせが来ないので、人が再試行する
 */
export const unreached = (error: unknown): boolean => error instanceof TypeError;

/** このページを開いてから、通信が戻った回数。見張りを外している間に戻ったことも分かるよう、ここでだけ数え続ける */
let returns = 0;
if (typeof window !== 'undefined')
  window.addEventListener('online', () => {
    returns += 1;
  });

/** 送っている 1 件の、通信が戻るのを待つ見張り */
export interface Reconnect {
  /** 見張りを続け、もう通信が戻っていれば送り直す。届かなかったと分かったときと、送れるようになったときに呼ぶ */
  catchUp(): void;
  /** 見張りを外し、again とその先のファイルを手放す。catchUp を呼ぶと、また見張る */
  stop(): void;
}

/**
 * 送り始めたときに作る見張り。届かなかったと分かるのが、通信が戻ったあとになることもあるので、送っている間から見張り、
 * その場合は分かったときに again を呼ぶ。again は送っている最中にも呼ばれるので、失敗しているときだけ送り直し、
 * 送り直すときは次の見張りを作ってこれを止める
 */
export function watchReconnect(again: () => void): Reconnect {
  const before = returns;
  window.addEventListener('online', again);
  return {
    catchUp() {
      window.addEventListener('online', again);
      if (returns > before) again();
    },
    stop() {
      window.removeEventListener('online', again);
    },
  };
}
