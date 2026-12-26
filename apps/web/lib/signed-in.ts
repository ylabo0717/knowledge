/**
 * このタブから見て、いまログインしている人。ログインの画面と、書いた人を添えた要求の結果（lib/api.ts）から分かる。
 * ほかのタブで別の人がログインすると変わる。is はその人。だれかがまだ分からなければ null で、not は、その人ではないと断られて分かった人
 */
let current: { is: string | null; not: readonly string[] } = { is: null, not: [] };

const loginListeners = new Set<(userId: string) => void>();
const changeListeners = new Set<() => void>();

/** このタブのログインの画面で人がログインしたら listener を呼ぶ（lib/editor-session.ts） */
export function whenSignedIn(listener: (userId: string) => void) {
  loginListeners.add(listener);
}

/** いまログインしている人について分かったことが変わったら listener を呼ぶ */
export function whenSignedInKnown(listener: () => void) {
  changeListeners.add(listener);
}

function learn(next: typeof current) {
  current = next;
  for (const listener of changeListeners) listener();
}

/**
 * ログインの画面が、ログインした人を伝える。前の人が書いた原稿がこのタブに残っているかもしれないので、ページを読み込み直す前に呼ぶ。
 * ログインの画面から書く画面の処理を読み込まずに済むよう、分けて置く
 */
export function tellSignedIn(userId: string) {
  learn({ is: userId, not: [] });
  for (const listener of loginListeners) listener(userId);
}

/** userId の人として送った要求の結果から、いまログインしているのがその人かを覚える */
export function writerSignedIn(userId: string, signedIn: boolean) {
  if (signedIn ? current.is === userId : isWriterReplaced(userId)) return;
  learn(signedIn ? { is: userId, not: [] } : { is: null, not: [...current.not, userId] });
}

/** いまログインしているのが userId とは別の人だと分かっているか */
export const isWriterReplaced = (userId: string): boolean =>
  current.is === null ? current.not.includes(userId) : current.is !== userId;
