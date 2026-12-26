/**
 * 応答を待ってからフォーカスを移す操作（発行した値の欄へ、押して消えたボタンの隣へ、など）が、押したときに呼ぶ。
 * 返す関数は、移してよいか（押したときの部品にあるままか、その部品が消えるか押せなくなって外れたか）を返す。
 * 待つ間に利用者がほかの所へ移したフォーカスは奪わない
 */
export function focusStays(): () => boolean {
  const from = document.activeElement;
  return () => document.activeElement === from || document.activeElement === document.body;
}
