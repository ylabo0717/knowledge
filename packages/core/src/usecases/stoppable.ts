/** 何件も続けて処理するジョブが受け取る、止める頼み */
export interface Stoppable {
  /**
   * プロセスを止めるときに aborted が true になる（AbortSignal を渡す）。いまの 1 件を記録まで終えたら、次に取りかからずに返る
   * （残りは次の回が続ける）。1 件の途中で切ると、送ったのに記録していないメールをもう一度送ったり、変換をやり直したりするため
   */
  stopping?: { readonly aborted: boolean };
}
