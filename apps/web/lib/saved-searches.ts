import {
  type Contract,
  contract,
  DEFAULT_SEARCH_MATCH,
  DEFAULT_SEARCH_SCOPE,
  DEFAULT_SEARCH_SORT,
  DEFAULT_SEARCH_TARGET,
  tagKey,
  tagKeyText,
} from '@knowledge/contract';
import { z } from 'zod';
import {
  NEW_SEARCH_MATCH,
  NEW_SEARCH_TARGET,
  type SearchQuery,
  searchPageStart,
  searchPath,
} from './note-display';
import { isReadingOff, SAVED_SEARCHES_KEY } from './reading-marks';
import { type ConditionWords, type SearchOption, searchOptions } from './search-display';

/**
 * 検索の条件に名前を付けて保存し、次も同じ条件の最新の結果を開けるようにする。
 * 同じ端末の localStorage にだけ残し、サーバーには送らない。残すのは条件と名前だけで、ページの位置（cursor）と結果は残さないので、
 * 開くといつも先頭のページから、いまの索引で探す。期間（過去 7 日など）も指定のまま残し、開くたびにその時から数える。
 * 保存は本人が「保存」を押したときだけで、検索の履歴は残さない。端末に残すのは 1 人分だけで、ほかの人が使うと前の人の分を消す。
 * ログアウトと端末で残さない設定で、読み位置・フィードの確認位置と一緒に消える（reading-marks.ts）
 */

/** 保存できる数。トップにすべてを並べるので少なくし、超えて保存しようとしたら断る（黙って古いものを消さない） */
export const SAVED_SEARCH_LIMIT = 10;

/** 検索の入力（GET /search）の zod スキーマ。保存する条件はここから導き、書き直さない */
const searchInput = contract.search['~orpc'].inputSchema as NonNullable<
  Contract['search']['~orpc']['inputSchema']
>;

/**
 * 保存する検索の条件。検索の入力から、ページの位置（cursor）と 1 ページの件数（limit）を除いたもの。
 * 言葉なしで書いた人・タグで絞った一覧も開けるよう q は空でもよいが、言葉も書いた人もタグもない条件は探すものがないので残さない
 */
const savedConditions = z
  .object(searchInput.shape)
  .omit({ cursor: true, limit: true })
  .extend({ q: searchInput.shape.q.or(z.literal('')) })
  .refine(({ q, author, tag }) => q !== '' || Boolean(author) || Boolean(tag));
export type SavedConditions = z.output<typeof savedConditions>;

/** 保存した検索。name は本人が付けた名前で、null なら条件から作った名前（conditionsLabel）で出す */
const savedSearch = z.object({ name: z.string().nullable(), conditions: savedConditions });
export type SavedSearch = z.output<typeof savedSearch>;

type SavedSearchStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** 条件を見分けるもの。開くパス（続きの位置なし）が、タグの大文字と小文字などの表記の違いを除いて同じなら同じ条件 */
const keyOf = ({ tag, ...conditions }: SavedConditions) =>
  searchPath({ ...conditions, tag: tag && tagKeyText(tagKey(tag)) });

/** 同じ条件か（開くと同じ検索になるか） */
export function sameConditions(a: SavedConditions, b: SavedConditions): boolean {
  return keyOf(a) === keyOf(b);
}

/**
 * 検索の結果のページの条件のうち、保存するもの。続きの位置は除く。言葉なしで絞った一覧なら、その一覧が使わない条件も除き、
 * それだけが違う同じ一覧を別の保存にしない（一致のしかた・並び順・探すところ・期間は searchPageStart が除く。
 * 一致のしかたは前からの既定（連続一致）にして残し、前に保存した同じ一覧と同じ条件と見る。開くと一覧の検索欄は新しく探すときの既定になる）。
 * 探せない条件（言葉も絞り込みもない案内だけのページ、言葉が長すぎるページ、すべての語で語が多すぎるページ、おすすめで使えない探すところか並び順のページ）なら null
 */
export function savedConditionsOf(query: SearchQuery): SavedConditions | null {
  const start = searchPageStart(query);
  if (start.kind !== 'filtered' && start.kind !== 'search') return null;
  const used =
    start.kind === 'filtered'
      ? { ...start.query, match: DEFAULT_SEARCH_MATCH, target: DEFAULT_SEARCH_TARGET }
      : query;
  return (
    savedConditions.safeParse({
      ...used,
      author: used.author || undefined,
      tag: used.tag || undefined,
    }).data ?? null
  );
}

/**
 * 条件から作る名前。言葉・タグ・書いた人と、既定から変えた探す範囲・探すところ・期間・AI 生成を除くか・並び順を、検索の結果のページの選択肢と同じ名前で並べる。
 * 探すところは、新しく探すときの既定（添付ファイルも含む）でなければ書く。一致のしかたも、新しく探すときの既定（おすすめ）でなければ書く（1 語でも、すべての語と連続一致はおすすめと結果が変わる）
 */
export function conditionsLabel(conditions: SavedConditions, t: ConditionWords): string {
  const { q, match, author, tag } = conditions;
  const options = searchOptions(conditions, t);
  const changed = (list: readonly SearchOption[], isDefault: boolean) =>
    isDefault ? null : (list.find((option) => option.current)?.label ?? null);
  return [
    q === ''
      ? null
      : match === NEW_SEARCH_MATCH
        ? t('quoted', { text: q })
        : t('withNote', { label: t('quoted', { text: q }), note: t(`match.${match}`) }),
    tag ? `#${tag}` : null,
    author ? `@${author}` : null,
    changed(options.scope, conditions.scope === DEFAULT_SEARCH_SCOPE),
    changed(options.target, q === '' || conditions.target === NEW_SEARCH_TARGET),
    changed(options.period, conditions.period === undefined),
    conditions.aiGenerated ? t('hideAiGenerated') : null,
    changed(options.sort, conditions.sort === DEFAULT_SEARCH_SORT),
  ]
    .filter((part) => part !== null)
    .join(' ');
}

/** 保存した検索の名前。付けた名前がなければ条件から作る */
export function savedSearchTitle(search: SavedSearch, t: ConditionWords): string {
  return search.name ?? conditionsLabel(search.conditions, t);
}

/** この端末の保存した検索を消す */
function forget(storage: Pick<Storage, 'removeItem'>): void {
  try {
    storage.removeItem(SAVED_SEARCHES_KEY);
  } catch {
    // 使えないストレージには、もともと残っていない
  }
}

/**
 * userId の人の保存した検索。端末で残さない設定・使えないストレージ・壊れた記録なら空で、形の合わない保存だけを除いてほかは使う。
 * ほかの人の保存が残っていれば（利用者が替わった）、検索語を残さないようその場で消して空を返す
 */
function load(storage: SavedSearchStorage, userId: string): SavedSearch[] {
  if (isReadingOff(storage)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(storage.getItem(SAVED_SEARCHES_KEY) ?? 'null');
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null) return [];
  const { userId: owner, searches } = parsed as Record<string, unknown>;
  if (owner !== userId) {
    forget(storage);
    return [];
  }
  if (!Array.isArray(searches)) return [];
  const seen = new Set<string>();
  return searches.flatMap((value) => {
    const search = savedSearch.safeParse(value).data;
    if (search === undefined || seen.has(keyOf(search.conditions))) return [];
    seen.add(keyOf(search.conditions));
    return [search];
  });
}

/** 残す。残せなければ（容量の上限・ブラウザーが断った）false */
function store(storage: SavedSearchStorage, userId: string, searches: SavedSearch[]): boolean {
  try {
    storage.setItem(SAVED_SEARCHES_KEY, JSON.stringify({ userId, searches }));
    return true;
  } catch {
    return false;
  }
}

/** userId の人の保存した検索。保存した新しい順 */
export function savedSearches(storage: SavedSearchStorage, userId: string): SavedSearch[] {
  return load(storage, userId);
}

/**
 * 条件を保存した結果。saved は新しく保存した、already は同じ条件を保存済み（二重に残さない）。
 * full は上限に達している、off は端末で残さない設定か使えないストレージ、failed は残せなかった
 */
export type SaveResult =
  { kind: 'saved' | 'already'; search: SavedSearch } | { kind: 'full' | 'off' | 'failed' };

/** 条件を、名前を付けずに（条件から作った名前で）先頭に保存する */
export function saveSearch(
  storage: SavedSearchStorage,
  userId: string,
  conditions: SavedConditions,
): SaveResult {
  if (isReadingOff(storage)) return { kind: 'off' };
  const searches = load(storage, userId);
  const saved = searches.find((search) => sameConditions(search.conditions, conditions));
  if (saved !== undefined) return { kind: 'already', search: saved };
  if (searches.length >= SAVED_SEARCH_LIMIT) return { kind: 'full' };
  const search: SavedSearch = { name: null, conditions };
  return store(storage, userId, [search, ...searches])
    ? { kind: 'saved', search }
    : { kind: 'failed' };
}

/**
 * 保存した検索を変えた結果。missing は変えようとした保存がない（ほかのタブで消した・変えた）、
 * duplicate はほかの保存と同じ条件になる、off は端末で残さない設定、failed は残せなかった
 */
export type SavedSearchChange = 'changed' | 'missing' | 'duplicate' | 'off' | 'failed';

/** target の条件の保存を next で置き換える（null なら消す）。並びの位置は変えない */
function update(
  storage: SavedSearchStorage,
  userId: string,
  target: SavedConditions,
  next: (search: SavedSearch) => SavedSearch | null,
): SavedSearchChange {
  if (isReadingOff(storage)) return 'off';
  const searches = load(storage, userId);
  const index = searches.findIndex((search) => sameConditions(search.conditions, target));
  const found = searches[index];
  if (found === undefined) return 'missing';
  const replaced = next(found);
  const list = replaced === null ? searches.toSpliced(index, 1) : searches.with(index, replaced);
  return store(storage, userId, list) ? 'changed' : 'failed';
}

/** 名前を付ける。前後の空白を除いて空なら、条件から作った名前に戻す */
export function renameSavedSearch(
  storage: SavedSearchStorage,
  userId: string,
  target: SavedConditions,
  name: string,
): SavedSearchChange {
  return update(storage, userId, target, (search) => ({ ...search, name: name.trim() || null }));
}

/** 保存した検索の条件を conditions に変える。付けた名前は保ち、条件から作った名前は新しい条件に合わせる */
export function replaceSavedConditions(
  storage: SavedSearchStorage,
  userId: string,
  target: SavedConditions,
  conditions: SavedConditions,
): SavedSearchChange {
  const taken = load(storage, userId).some(
    (search) =>
      sameConditions(search.conditions, conditions) && !sameConditions(conditions, target),
  );
  if (taken) return 'duplicate';
  return update(storage, userId, target, (search) => ({ ...search, conditions }));
}

/** 保存した検索を消す */
export function removeSavedSearch(
  storage: SavedSearchStorage,
  userId: string,
  target: SavedConditions,
): SavedSearchChange {
  return update(storage, userId, target, () => null);
}
