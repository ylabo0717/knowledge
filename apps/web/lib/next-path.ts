/**
 * ログインのあとに戻る先（?next=）。ほかのサイトへ飛ばされないよう、同じサイトのパスだけを通す。
 * ブラウザーと同じ規則で URL として読み（タブや改行を除き、\ を / とみなす）、オリジンが変わらないかを見る
 */

const BASE = 'http://knowledge.invalid';

/** 同じサイトのパスならそれを、そうでなければトップ（/）を返す */
export function safeNextPath(next: string | null): string {
  if (!next?.startsWith('/')) return '/';
  const url = new URL(next, BASE);
  const path = `${url.pathname}${url.search}${url.hash}`;
  // 「/.//evil.example」は読み直すと //evil.example になり、ほかのサイトを指す
  return url.origin === BASE && !path.startsWith('//') ? path : '/';
}

/** ログインの画面のパス。ログインしたら path に戻る */
export function loginPath(path: string): string {
  return `/login?next=${encodeURIComponent(path)}`;
}
