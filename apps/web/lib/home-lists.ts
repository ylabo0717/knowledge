import { type AiGeneratedFilter, aiGeneratedFilter } from '@knowledge/contract';

/**
 * トップに並べる一覧の表。キーは URL のクエリ list の値で、続きの位置（API の nextCursor）を送るクエリの名前（cursorParam）を対応させる。
 * 名前・1 行の説明・続きへのリンクの名前・終わりの案内は Home.lists の文言に、同じキーで置く。トップは一度に 1 つの一覧だけを出す。
 * 並びは切り替えの順で、先頭が list のない URL（/）で出す一覧。cursorParam は一覧ごとに分け、切り替えを入れる前の
 * /?cursor=（新しいノート）と /?feed=（フィード）をそのまま続きとして読む
 */
export const homeLists = {
  updates: { cursorParam: 'cursor' },
  unread: { cursorParam: 'unread' },
  feed: { cursorParam: 'feed' },
  following: { cursorParam: 'following' },
} as const satisfies Record<string, { cursorParam: string }>;

export type HomeList = keyof typeof homeLists;

/** list のない URL で出す一覧 */
const defaultList: HomeList = 'updates';

const listKeys = Object.keys(homeLists) as HomeList[];

function isHomeList(value: string): value is HomeList {
  return Object.hasOwn(homeLists, value);
}

/** トップの URL が指すもの。list はいま出す一覧、cursors は URL にある一覧ごとの続きの位置、aiGenerated は AI 生成のノートを除くか（API の aiGenerated と同じ値） */
export interface HomePosition {
  list: HomeList;
  cursors: Partial<Record<HomeList, string>>;
  aiGenerated?: AiGeneratedFilter | undefined;
}

/**
 * トップの URL のクエリ（Next.js の searchParams）から、出す一覧と一覧ごとの位置を読む。同じ名前を 2 度付けた値は使わない。
 * list がない（か知らない値の）ときは、位置が 1 つの一覧の分だけならその一覧（切り替えを入れる前の /?feed=…）、ほかは先頭の一覧
 */
export function homePosition(query: Record<string, string | string[] | undefined>): HomePosition {
  const cursors: HomePosition['cursors'] = {};
  for (const list of listKeys) {
    const cursor = query[homeLists[list].cursorParam];
    if (typeof cursor === 'string') cursors[list] = cursor;
  }
  const aiGenerated = aiGeneratedFilter.safeParse(query.aiGenerated).data;
  const { list } = query;
  if (typeof list === 'string' && isHomeList(list)) return { list, cursors, aiGenerated };
  const [only, ...rest] = listKeys.filter((key) => cursors[key] !== undefined);
  return {
    list: only !== undefined && rest.length === 0 ? only : defaultList,
    cursors,
    aiGenerated,
  };
}

/** list の一覧を cursor の位置（省けば先頭）から出すトップのパス。ほかの一覧の位置は持たない。aiGenerated を渡せば、AI 生成のノートを除いたまま移る */
export function homeListPath(
  list: HomeList,
  { cursor, aiGenerated }: { cursor?: string | undefined } & Pick<HomePosition, 'aiGenerated'> = {},
): string {
  const query = new URLSearchParams();
  if (list !== defaultList) query.set('list', list);
  if (cursor !== undefined) query.set(homeLists[list].cursorParam, cursor);
  if (aiGenerated) query.set('aiGenerated', aiGenerated);
  return query.size === 0 ? '/' : `/?${query}`;
}

/** 一覧の切り替えのリンク。表の順に並べ、行き先はその一覧の URL にある位置（なければ先頭）。current はいま出している一覧 */
export function homeTabs(
  position: HomePosition,
): { list: HomeList; href: string; current: boolean }[] {
  return listKeys.map((list) => ({
    list,
    href: homeListPath(list, {
      cursor: position.cursors[list],
      aiGenerated: position.aiGenerated,
    }),
    current: list === position.list,
  }));
}
