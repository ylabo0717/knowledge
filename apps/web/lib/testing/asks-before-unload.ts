/** タブを閉じる・読み込み直すときに、ブラウザーに確かめさせるか */
export function asksBeforeUnload(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
