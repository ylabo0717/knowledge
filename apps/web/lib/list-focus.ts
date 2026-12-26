/**
 * 一覧を替える操作（続き・先頭へのリンク、条件を外すリンク、検索欄）のあとに、新しい一覧の先頭へフォーカスを移すための覚え。
 * 押したリンクは一覧の下に残るか消え、検索欄は作り直されるので、そのままではキーボードの位置が一覧の下か、ページの先頭になる。
 * 替わったことだけでは読み直しと見分けられないので、押したときと、一覧の中にフォーカスがあるまま戻る・進むときに覚えておく（app/list-start.tsx）
 */
let wanted: { pathname: string; from: Element | null } | null = null;

const forget = () => {
  wanted = null;
  window.removeEventListener('popstate', forget);
  window.removeEventListener('click', forget, true);
};

/** pathname の一覧に替わったら、先頭へ移す。待つ間に、ほかのリンクを押すか戻ったら忘れる */
export function wantListFocus(pathname: string): void {
  wanted = { pathname, from: document.activeElement };
  window.addEventListener('popstate', forget);
  window.addEventListener('click', forget, true);
}

/** 一覧が替わった。先頭へ移すなら true。待つ間に、ほかの所（検索欄など）へ移ったフォーカスは奪わない */
export function takeListFocus(): boolean {
  if (wanted === null) return false;
  const { pathname, from } = wanted;
  forget();
  const now = document.activeElement;
  return (
    pathname === window.location.pathname && (now === null || now === document.body || now === from)
  );
}
