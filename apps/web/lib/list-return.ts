/**
 * 一覧の行のリンクで移ったあと、戻る・進むでその一覧にまた来たときに、押したリンクへフォーカスを戻すための手掛かり。
 * 一覧の条件と位置は URL に、スクロールの位置はブラウザーと Next.js が戻すので、
 * 足りないフォーカスだけを補う。手掛かりは移る前の一覧の履歴の項目（history.state）に残し、記事の URL には付けない。
 * 同じ URL でもリンクで開き直した一覧は別の履歴の項目で、手掛かりがないので、フォーカスを動かさない。
 * 戻したら消す（そのあと手掛かりを残さないリンクで離れて戻ったときに、ブラウザーが戻したスクロールを古い行へ動かさない）
 */
export interface ListReturn {
  /** 押したリンクのある行の、一覧の中の位置（0 から）。行の外の、続きへのリンクなど（app/list-start.tsx の ListLink）なら null */
  row: number | null;
  /** 押したリンクの href 属性の値 */
  href: string;
}

/** history.state の中の手掛かりの名前。Next.js が持つ名前（__NA など）とぶつけない */
const key = 'knowledgeListReturn';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** 履歴の項目の state に、押したリンクの手掛かりを足したもの。Next.js が持つ state はそのまま残す */
export function withListReturn(state: unknown, mark: ListReturn): Record<string, unknown> {
  return { ...(isRecord(state) ? state : {}), [key]: mark };
}

/** 履歴の項目の state から手掛かりを除いたもの。Next.js が持つ state はそのまま残す */
export function withoutListReturn(state: unknown): Record<string, unknown> {
  const { [key]: _mark, ...rest } = isRecord(state) ? state : {};
  return rest;
}

/** 履歴の項目の state から手掛かりを読む。ない・形が違うときは null */
export function listReturnOf(state: unknown): ListReturn | null {
  if (!isRecord(state)) return null;
  const mark = state[key];
  if (!isRecord(mark)) return null;
  const { row, href } = mark;
  return (row === null || Number.isInteger(row)) && typeof href === 'string'
    ? { row: row as number | null, href }
    : null;
}

/**
 * 戻ったときにフォーカスを置くリンク（行と、行の中のリンクの位置）。rows は一覧の行ごとの、リンクの href 属性の値。
 * 同じ href のリンクがある行のうち、手掛かりの行にいちばん近い行のものにする（取り直した一覧で行がずれても、同じ記事に戻る。
 * フィードは同じノートが版ごとに何度か並ぶので、位置で見分ける）。どの行にもなければ（読めなくなって一覧から外れた）null
 */
export function returnTarget(
  rows: readonly (readonly string[])[],
  mark: { row: number; href: string },
): { row: number; link: number } | null {
  let found: { row: number; link: number } | null = null;
  for (const [row, links] of rows.entries()) {
    const link = links.indexOf(mark.href);
    if (link === -1) continue;
    if (found === null || Math.abs(row - mark.row) < Math.abs(found.row - mark.row)) {
      found = { row, link };
    }
  }
  return found;
}
