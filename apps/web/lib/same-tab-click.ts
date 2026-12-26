/**
 * リンクのクリックが、このタブのまま移るものか。修飾キー付き（新しいタブ・ウィンドウで開く、保存する）や
 * 左ボタン以外のクリックは、このタブを離れないので、このタブに残すもの（移る先への手掛かり）を書かない
 */
export const opensInThisTab = (
  event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
): boolean =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
