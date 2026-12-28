/**
 * このタブから見て、いまログインしている人。ログインの画面と、書いた人を添えた要求の結果（lib/api.ts）から分かる。
 * ほかのタブで別の人がログインすると変わる。is はその人。だれかがまだ分からなければ null で、not は、その人ではないと断られて分かった人
 */
// ほかのタブからログインの合図を受け、本人を確かめ直すまでは、どの原稿も見せない
let current: { is: string | null; not: readonly string[] } | null = { is: null, not: [] };
const channel =
  typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('knowledge-sign-in')
    : null;

// 送った順を覚え、ログインや新しい確認より前の要求が遅れて返っても、前の人に戻さない
let sequence = 0;
let learned = 0;
export const beginSignInCheck = () => ++sequence;

const loginListeners = new Set<(userId: string) => void>();
const changeListeners = new Set<() => void>();

/** このタブのログインの画面で人がログインしたら listener を呼ぶ（lib/editor-session.ts） */
export function whenSignedIn(listener: (userId: string) => void) {
  loginListeners.add(listener);
}

/** いまログインしている人について分かったことが変わったら listener を呼ぶ */
export function whenSignedInKnown(listener: () => void) {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

function learn(next: typeof current, check = beginSignInCheck()) {
  learned = check;
  current = next;
  for (const listener of changeListeners) listener();
}

/** タブの間で利用者の情報は渡さず、いまのセッションでサーバーに聞き直す */
export function whenSignedInElsewhere(refresh: () => void) {
  channel?.addEventListener('message', () => {
    learn(null);
    refresh();
  });
}

/**
 * ログインの画面が、ログインした人を伝える。前の人が書いた原稿がこのタブに残っているかもしれないので、ページを読み込み直す前に呼ぶ。
 * ログインの画面から書く画面の処理を読み込まずに済むよう、分けて置く
 */
export function tellSignedIn(userId: string) {
  learn({ is: userId, not: [] });
  channel?.postMessage(null);
  for (const listener of loginListeners) listener(userId);
}

/** userId の人として送った要求の結果から、いまログインしているのがその人かを覚える */
export function writerSignedIn(userId: string, signedIn: boolean, check = beginSignInCheck()) {
  if (check < learned) return;
  // 同じ結果でも、それより前の応答を採用しない。確認中の「非表示」はまだ交代が分かったわけではない
  learned = check;
  if (current !== null && (signedIn ? current.is === userId : isWriterReplaced(userId))) return;
  learn(
    signedIn ? { is: userId, not: [] } : { is: null, not: [...(current?.not ?? []), userId] },
    check,
  );
}

/** 原稿を隠す理由。ほかのタブでログインしたら、本人を確かめられるまでは隠す */
export function hiddenDraftReason(userId: string) {
  if (current === null) return 'checkingWriter';
  const changed = current.is === null ? current.not.includes(userId) : current.is !== userId;
  return changed ? 'writerChanged' : null;
}

export const isWriterReplaced = (userId: string): boolean => hiddenDraftReason(userId) !== null;
