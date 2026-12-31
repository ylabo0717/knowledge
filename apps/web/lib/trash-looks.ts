/** ゴミ箱の一覧で見える、題（仮見出しも含む）と書き出し */
type TrashLooks = { title: string; opening: string | null };

/** 画面では続いた空白が 1 つになり、前後の空白は見えない */
const asSeen = (text: string) => text.replace(/\s+/g, ' ').trim();

/** 見え方が同じものがほかにもあるもの。題と書き出しでは見分けられないので、この行にだけ ID を出す */
export function alikeItems<T>(items: readonly T[], looksOf: (item: T) => TrashLooks): Set<T> {
  const first = new Map<string, T>();
  const alike = new Set<T>();
  for (const item of items) {
    const { title, opening } = looksOf(item);
    // つなげた文字では題と書き出しの境目を取り違えるので、組のまま比べる
    const looks = JSON.stringify([asSeen(title), asSeen(opening ?? '')]);
    const before = first.get(looks);
    if (before === undefined) first.set(looks, item);
    else alike.add(before).add(item);
  }
  return alike;
}
