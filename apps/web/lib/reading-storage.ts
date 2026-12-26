/** この端末の localStorage。使えなければ（ブラウザーの設定で禁じているなど）null で、記録も案内もしない */
export function readingStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
