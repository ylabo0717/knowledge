import { opensInThisTab } from './same-tab-click';

/**
 * 保存や API の応答を待ってから移る操作（「書く」、「ゴミ箱に移す」、「このバージョンに戻す」など）。
 * 待つ間も画面は使えるので、ほかのページへ移っているか、ほかの所へ移る操作をしていれば、待ち終えても移らない。
 * あとから飛ばすと、移った先で書いている途中の画面が替わってしまう
 */
export interface PendingMove {
  /** 待ち終えたいまも移ってよいか。押したときの画面のままで、あとから別の移る操作をしていなければ移る */
  stands(): boolean;
}

/** いまの画面か、リンクの先の画面。同じ画面の節（#）へ移っただけなら変わらない */
const here = ({ pathname, search }: Pick<Location, 'pathname' | 'search'> = window.location) =>
  pathname + search;

/** 最後に始めた操作と、始めたときの画面 */
let latest: { from: string } | null = null;

/** 移る操作を押したときに、待ち始める前に呼ぶ */
export function startMove(): PendingMove {
  const move = { from: here() };
  latest = move;
  // リンクを押して始めた操作なら、そのクリックの捕捉（capture）はもう済んでいるので、取りやめるのはこのあとに押したリンクだけ
  document.addEventListener('click', linkPressed, true);
  return { stands: () => latest === move && here() === move.from };
}

/** あとからほかのページへのリンクを押したら、そちらを優先する。移り先を読み込む間は URL が変わらないので、押したことで見分ける */
function linkPressed(event: MouseEvent) {
  const link = event.target instanceof Element ? event.target.closest('a') : null;
  if (link === null || link.target === '_blank' || !opensInThisTab(event)) return;
  if (here(link) !== here()) latest = null;
}

/** 画面はそのままで、いまの履歴の URL だけを path に替える（作ったノートの URL など）。待っている操作は続ける */
export function renameHere(path: string): void {
  const from = here();
  window.history.replaceState(null, '', path);
  if (latest?.from === from) latest.from = here();
}
