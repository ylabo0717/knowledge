/**
 * このタブから見て、いまログインしている人。ログインの画面と、書いた人を添えた要求の結果（lib/api.ts）から分かる。
 * 最初はサーバーがその人のために描いた画面を使う。交代を知ったあとは、本人と確認できた人にだけ原稿を見せる
 */
type SignIn =
  | { kind: 'initial' }
  | { kind: 'checking' }
  | { kind: 'confirmed'; userId: string }
  | { kind: 'refused'; writers: readonly string[] };

let current: SignIn = { kind: 'initial' };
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

function learn(next: SignIn, check = beginSignInCheck()) {
  learned = check;
  current = next;
  for (const listener of changeListeners) listener();
}

/** タブの間で利用者の情報は渡さず、いまのセッションでサーバーに聞き直す */
export function whenSignedInElsewhere(refresh: () => void) {
  channel?.addEventListener('message', () => {
    learn({ kind: 'checking' });
    refresh();
  });
}

/**
 * ログインの画面が、ログインした人を伝える。前の人が書いた原稿がこのタブに残っているかもしれないので、ページを読み込み直す前に呼ぶ。
 * ログインの画面から書く画面の処理を読み込まずに済むよう、分けて置く
 */
export function tellSignedIn(userId: string) {
  learn({ kind: 'confirmed', userId });
  channel?.postMessage(null);
  for (const listener of loginListeners) listener(userId);
}

/** userId の人として送った要求の結果から、いまログインしているのがその人かを覚える */
export function writerSignedIn(userId: string, signedIn: boolean, check = beginSignInCheck()) {
  if (check < learned) return;
  // 同じ結果でも、それより前の応答を採用しない
  learned = check;
  if (signedIn) {
    if (current.kind === 'confirmed' && current.userId === userId) return;
    learn({ kind: 'confirmed', userId }, check);
    return;
  }
  // 前の人の保存を断られても、すでに確認した別の人の情報は取り消さない
  if (isWriterReplaced(userId)) return;
  const writers = current.kind === 'refused' ? current.writers : [];
  learn({ kind: 'refused', writers: [...writers, userId] }, check);
}

/** 原稿を隠す理由。ほかのタブでログインしたら、本人を確かめられるまでは隠す */
export function hiddenDraftReason(userId: string) {
  if (current.kind === 'initial') return null;
  if (current.kind === 'checking') return 'checkingWriter';
  // 保存を断られても、いまログインしているのがだれかは分からない
  return current.kind === 'confirmed' && current.userId === userId ? null : 'writerChanged';
}

/** 離れた原稿のためにログアウトを止めなくてよいのは、本人ではないと分かったときだけ */
export function isWriterReplaced(userId: string): boolean {
  if (current.kind === 'confirmed') return current.userId !== userId;
  return current.kind === 'refused' && current.writers.includes(userId);
}
