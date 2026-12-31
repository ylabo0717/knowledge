/** ゴミ箱の一覧で見える、題（仮見出しも含む）と書き出し */
type TrashLooks = { title: string; opening: string | null };

/** 見え方が同じ行がほかにもある行の番号。題と書き出しでは見分けられないので、この行にだけ ID を出す */
export function alikeRows(rows: readonly TrashLooks[]): ReadonlySet<number> {
  const first = new Map<string, number>();
  const alike = new Set<number>();
  rows.forEach(({ title, opening }, row) => {
    // つなげた文字では題と書き出しの境目を取り違えるので、組のまま比べる
    const looks = JSON.stringify([title, opening]);
    const before = first.get(looks);
    if (before === undefined) first.set(looks, row);
    else alike.add(before).add(row);
  });
  return alike;
}
