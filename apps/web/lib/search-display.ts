import {
  DEFAULT_SEARCH_SCOPE,
  HYBRID_SEARCH_CONDITIONS,
  hybridTarget,
  SEARCH_PERIOD_DAYS,
  type SearchMatch,
  type SearchPeriod,
  type SearchTarget,
  searchPeriod,
  searchScope,
  searchSort,
  searchTarget,
  searchTerms,
} from '@knowledge/contract';
import type { Words } from '../i18n/words';
import type { ApiClient, SearchParaphrase, SearchResult } from './api';
import type { ListPage } from './list-page';
import {
  FULL_TEXT_MATCH,
  fullTextIfUnsupported,
  hybridReturnTarget,
  hybridSearchPath,
  refusedText,
  type SearchQuery,
  searchPath,
} from './note-display';

/** 検索の結果のページの見せ方 */

/** 文字列の一部。mark は探した語に一致したところ */
export interface HighlightPart {
  text: string;
  mark: boolean;
}

/**
 * 題や抜粋の、探した語に一致したところに印を付けて分ける。patterns は検索の応答の highlights（語ごとの正規表現。照合と同じ決まりで
 * API が作る。英字の大小を区別せず、語の中の空白の並びはどの長さの空白にも一致し、おすすめとすべての語では識別子全体で照合する）。
 * 語ごとに一致したところを重なりも含めてすべて集め、重なったところは 1 つの印にまとめる（「東京 京都」の「東京都」は「東京都」に付ける）。
 * 濁点を分けて書いた題にも印を付けられるよう、照合と同じく 1 文字にまとめた形（NFC。見た目は変わらない）にして返す
 */
export function highlightParts(written: string, patterns: readonly string[]): HighlightPart[] {
  const text = written.normalize('NFC');
  const ranges: { start: number; end: number }[] = [];
  for (const source of patterns) {
    const pattern = new RegExp(source, 'giu');
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
      ranges.push({ start: match.index, end: match.index + match[0].length });
      // 同じ語の重なった一致も拾うため、次は一致の最初の文字の次から探す。u フラグの正規表現は、サロゲートペアの途中を指すと
      // ペアの頭に戻して探すので、1 つ（UTF-16 の 1 単位）先にすると同じところにまた一致して終わらない。文字（コードポイント）の長さだけ進める
      const first = text.codePointAt(match.index) ?? 0;
      pattern.lastIndex = match.index + (first > 0xffff ? 2 : 1);
    }
  }
  const marks: { start: number; end: number }[] = [];
  for (const range of ranges.toSorted((a, b) => a.start - b.start)) {
    const previous = marks.at(-1);
    if (previous !== undefined && range.start < previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      marks.push({ ...range });
    }
  }
  const parts: HighlightPart[] = [];
  let last = 0;
  for (const { start, end } of marks) {
    if (start > last) parts.push({ text: text.slice(last, start), mark: false });
    parts.push({ text: text.slice(start, end), mark: true });
    last = end;
  }
  if (last < text.length || parts.length === 0) parts.push({ text: text.slice(last), mark: false });
  return parts;
}

/** 検索の条件の名前。値ごとの名前は、契約の値と同じ名前の文言に置く。ブラウザーで動く、保存した検索の部品も使う */
export type ConditionWords = Words<'SearchConditions'>;

/** 検索の条件の名前（condition）と、サーバーで作る結果のページだけの文（text） */
export interface SearchWords {
  condition: ConditionWords;
  text: Words<'SearchDisplay'>;
}

/**
 * 検索の結果のカードで、題と抜粋に印を付ける正規表現（highlights は検索の応答のもの）。おすすめで意味だけで見つけた結果
 * （matchedIn が semantic）は語が一致していないので、どこにも印を付けない（ない一致を強調しない）
 */
export function markedHighlights(
  result: Pick<SearchResult, 'matchedIn'>,
  highlights: readonly string[],
): readonly string[] {
  return result.matchedIn === 'semantic' ? [] : highlights;
}

/**
 * 検索の結果のカードに書く、語がそろったところ。termCount は探した語の数で、1 語なら本文の節での一致を「同じ節」でなく「本文」と書く
 */
export function coverageText(
  result: Pick<SearchResult, 'coverage' | 'matchedIn'>,
  termCount: number,
  t: SearchWords,
): string {
  const label = t.text(
    result.coverage === 'section' && termCount === 1
      ? 'coverage.body'
      : `coverage.${result.coverage}`,
  );
  // 抜粋が本文の読む画面に出る 1 つの節の一致なら、説明を添えない
  if (result.matchedIn === 'body' || result.matchedIn === 'semantic') return label;
  return t.condition('withNote', { label, note: t.text(`matchedIn.${result.matchedIn}`) });
}

/**
 * 検索欄で選べる一致のしかた（この順に並べる）。新しく探すときの既定のおすすめ（NEW_SEARCH_MATCH）を先に置く。
 * 番号の部分一致は 0 件のときの提案（searchRetries）から選ぶので、いま選んでいる（current）ときだけ並べる
 */
export const matchChoices = (current: SearchMatch): readonly SearchMatch[] => [
  'hybrid',
  'all',
  'literal',
  ...(current === 'partial' ? (['partial'] as const) : []),
];

/** おすすめが何で探すかの説明。おすすめを使えないことを伝える文に添える */
const hybridDescription = (t: SearchWords) =>
  t.text('hybridDescription', { hybrid: t.condition('match.hybrid') });

/** 選んでいる探すところと並び順のうち、おすすめで使えないもの（契約の HYBRID_SEARCH_CONDITIONS と違うもの）の名前を括弧で囲んで並べる。なければ空 */
function fullTextOnlyOptions(
  { target, sort }: Pick<SearchQuery, 'target' | 'sort'>,
  t: SearchWords,
): string {
  const options = [
    hybridTarget(target) ? null : t.condition(`target.${target}`),
    sort === HYBRID_SEARCH_CONDITIONS.sort ? null : t.condition(`sort.${sort}`),
  ]
    .filter((label) => label !== null)
    .map((text) => t.condition('quoted', { text }));
  return options.length === 0
    ? ''
    : options.reduce((first, second) => t.text('joinOptions', { first, second }));
}

/** おすすめで使える探すところと並び順に戻しておすすめで探すリンク（hybridSearchPath）の文 */
const hybridReturnLabel = (query: SearchQuery, t: SearchWords) =>
  t.text('hybridReturn', {
    target: t.condition(`target.${hybridReturnTarget(query)}`),
    sort: t.condition(`sort.${HYBRID_SEARCH_CONDITIONS.sort}`),
    hybrid: t.condition('match.hybrid'),
  });

/** おすすめでない検索で、おすすめで使えない探すところか並び順を選んでいることの案内（fullTextOnlyNotice） */
export interface FullTextOnlyNotice {
  text: string;
  /** おすすめで使える条件に戻しておすすめで探すリンクの文とパス */
  hybridLabel: string;
  hybridPath: string;
}

/**
 * おすすめのほかの一致のしかたで、おすすめで使えない探すところ（タイトルのみ）か並び順（更新順）を選んでいれば、
 * おすすめではなく全文検索で探していることと、おすすめに戻すリンク。おすすめで探しているか、使えない条件を選んでいないか、
 * 言葉がおすすめで探せる語の数（契約の SEARCH_TERMS_MAX）を超える（連続一致だけで探せる）なら null
 */
export function fullTextOnlyNotice(query: SearchQuery, t: SearchWords): FullTextOnlyNotice | null {
  const options = fullTextOnlyOptions(query, t);
  if (query.match === 'hybrid' || options === '' || refusedText(query.q, 'hybrid') !== null) {
    return null;
  }
  return {
    text: t.text('fullTextOnly', {
      options,
      hybridDescription: hybridDescription(t),
      match: t.condition(`match.${query.match}`),
    }),
    hybridLabel: hybridReturnLabel(query, t),
    hybridPath: hybridSearchPath(query),
  };
}

/**
 * おすすめで、おすすめで使えない探すところか並び順を選んだ URL（searchPageStart の hybridUnsupported）の案内の文と、
 * 選んだ条件のまますべての語で探すリンク・おすすめで使える条件に戻すリンクの文
 */
export function hybridUnsupportedText(
  query: SearchQuery,
  t: SearchWords,
): {
  text: string;
  fullTextLabel: string;
  hybridLabel: string;
} {
  return {
    text: t.text('hybridUnsupported', {
      hybridDescription: hybridDescription(t),
      target: t.condition('target.title'),
      sort: t.condition('sort.updated'),
    }),
    fullTextLabel: t.text('keepFullText', {
      options: fullTextOnlyOptions(query, t),
      fullTextMatch: t.condition(`match.${FULL_TEXT_MATCH}`),
    }),
    hybridLabel: hybridReturnLabel(query, t),
  };
}

/** 探すところを 1 段だけ広げた先。いちばん広い（添付ファイルも含む）なら null */
const widerTargets: Record<SearchTarget, SearchTarget | null> = {
  title: 'any',
  any: 'withAttachments',
  withAttachments: null,
};
const periodLabel = (period: SearchPeriod | undefined, t: ConditionWords) =>
  period === undefined ? t('anyTime') : t('lastDays', { period: SEARCH_PERIOD_DAYS[period] });

/** 検索の条件の選択肢。path はその条件に変えた検索のパス */
export interface SearchOption {
  label: string;
  path: string;
  /** いま選んでいるか */
  current: boolean;
}

/**
 * 検索の結果のページで選べる探す範囲（ブックマーク内）・並び順・探すところ（タイトルのみ・添付ファイルも含む）・期間の選択肢。値と既定は契約の 1 か所で決めたものを使う。
 * 条件を変えると並びも結果も変わるので、続きの位置（cursor）は捨てて先頭から読む。範囲を変えてもほかの条件は残すので、
 * 記事を開かずにすべてのノートとブックマーク内を同じ条件で行き来できる。おすすめで、おすすめで使えない並び順か探すところを選ぶと、
 * 選んだ条件のまますべての語で探す（fullTextIfUnsupported。結果のページが fullTextOnlyNotice でそう書く）。おすすめには黙って戻さない
 */
export function searchOptions(
  query: SearchQuery,
  t: ConditionWords,
): {
  scope: SearchOption[];
  sort: SearchOption[];
  target: SearchOption[];
  period: SearchOption[];
} {
  const pathWith = (change: Partial<SearchQuery>) =>
    searchPath(fullTextIfUnsupported({ ...query, ...change, cursor: undefined }));
  return {
    scope: searchScope.options.map((scope) => ({
      label: t(`scope.${scope}`),
      path: pathWith({ scope }),
      current: (query.scope ?? DEFAULT_SEARCH_SCOPE) === scope,
    })),
    sort: searchSort.options.map((sort) => ({
      label: t(`sort.${sort}`),
      path: pathWith({ sort }),
      current: query.sort === sort,
    })),
    target: searchTarget.options.map((target) => ({
      label: t(`target.${target}`),
      path: pathWith({ target }),
      current: query.target === target,
    })),
    period: [undefined, ...searchPeriod.options].map((period) => ({
      label: periodLabel(period, t),
      path: pathWith({ period }),
      current: query.period === period,
    })),
  };
}

/** いまの条件から 1 つだけ変えた検索。label は何をどう変えるか（変える前と後）、query は変えた条件、path はその検索のパス */
export interface SearchRetry {
  label: string;
  path: string;
  query: SearchQuery;
  /** クリックする前に、条件を変えた先のノートの件数を示す提案だけに付ける。 */
  showsCount?: true | undefined;
}

/**
 * 文字の幅がふつうの書き方と違うかもしれない並び。英数字と、つながる番号の記号（_ . # -。packages/core の identifier.ts と同じ）と、
 * 半角カナと、つながる半角の記号（･ や ｢｣）。どちらともつながらない記号（（） や ｢｣）は、文の記号なので含めない
 */
const WIDTH_RUN =
  /[_.#\-＿．＃－]*[0-9A-Za-z０-９Ａ-Ｚａ-ｚ][0-9A-Za-z_.#\-０-９Ａ-Ｚａ-ｚ＿．＃－]*|[\uFF61-\uFF65]*[\uFF66-\uFF9F][\uFF61-\uFF9F]*/g;

/** 言葉の文字の幅を、ふつうの書き方（英数字は半角、カナは全角）にそろえる。英字の大文字と小文字は変えない */
const usualWidth = (text: string) => text.replace(WIDTH_RUN, (run) => run.normalize('NFKC'));

/**
 * 漢字・カタカナ・英数字に挟まれた 1 文字の助詞（復旧の手順 の の）。ひらがなに接するもの（この手順、手順のとき）は、助詞とは限らないので含めない。
 * 長音と半角の濁点・半濁点は、文字の種類がカタカナに入らないので足す
 */
const PARTICLE =
  /(?<=[\p{sc=Han}\p{sc=Katakana}\p{sc=Latin}0-9０-９ーｰﾞﾟ])[のをにがはでとへも](?=[\p{sc=Han}\p{sc=Katakana}\p{sc=Latin}0-9０-９ーｰﾞﾟ])/gu;

/**
 * 提案のもと。いまの条件で出せるなら、何をどう変えるかと、変える条件（1 つ）を返す。並べる順に書く。
 * hasIdentifierTerms は、言葉に識別子の語があるか（検索の応答の hasIdentifierTerms）。
 * 並び順は結果の有無を変えないので変えない
 */
type RetryRule = (
  query: SearchQuery,
  t: SearchWords,
  hasIdentifierTerms: boolean,
) => { label: string; change: Partial<SearchQuery>; count?: true } | null;

/**
 * 連続一致から、語に分けて探すように変えると広くなるか。空白がなければ一致は変わらない（同じ語の繰り返しは、すべての語なら 1 語で
 * 探すので広くなる）。上限より多ければ語に分けては探せない（searchPageStart の tooManyTerms）
 */
const widensBySplitting = (q: string) => /\s/.test(q.trim()) && refusedText(q, 'all') === null;

const retryScope: RetryRule = ({ scope }, t) =>
  scope === undefined || scope === DEFAULT_SEARCH_SCOPE
    ? null
    : {
        label: t.text('retryScope', {
          scope: t.condition(`scope.${scope}`),
          defaultScope: t.condition(`scope.${DEFAULT_SEARCH_SCOPE}`),
        }),
        change: { scope: undefined },
      };

// 金額だけのときに限って提案する。品番などの途中にあるカンマは残す。
const amountRetry: RetryRule = ({ q }, t) => {
  if (!/^[1-9]\d{0,2}(?:,\d{3})+円?$/.test(q)) return null;
  const amount = q.replaceAll(',', '');
  return { label: t.text('retryAmount', { amount }), change: { q: amount } };
};

const widthRetry: RetryRule = ({ q }, t) => {
  const width = usualWidth(q);
  if (width === q) return null;
  if (/^[0-9０-９]+$/.test(q))
    return { label: t.text('retryDigits', { width }), change: { q: width }, count: true };
  return { label: t.text('retryWidth', { q, width }), change: { q: width } };
};

/** 検索の応答 */
export type SearchResponse = Awaited<ReturnType<ApiClient['search']>>;

/**
 * ノートが見つかる最初のページまで読む。1 件も見つからなければ最後のページ、途中で読めなければ null。
 * 索引が古いと、読めるノートが続きのページにあっても、先頭のページが 0 件になることがあるため
 */
export async function firstFoundPage<
  Page extends Pick<SearchResponse, 'nextCursor'> & { results: readonly unknown[] },
>(read: (cursor?: string) => Promise<Page | null>) {
  let page = await read();
  while (page?.results.length === 0 && page.nextCursor !== null) page = await read(page.nextCursor);
  return page;
}

/**
 * 条件を変えた先で見つかったノートの件数の文。1 件も見つからないか、確かめられなければ null（勧めると、また 0 件の画面に行き着く）。
 * ノートが見つかったページの続きは読まない。添付や意味の検索が一時的に失敗した場合は件数を書かない
 */
export function retryCount(
  result:
    | (Pick<SearchResponse, 'nextCursor' | 'attachmentSearch' | 'semanticReason'> & {
        results: readonly unknown[];
      })
    | null,
  t: Words<'Search'>,
) {
  const count = result?.results.length;
  if (!count) return null;
  if (result.attachmentSearch === 'failed' || result.semanticReason === 'temporary') return '';
  return t(result.nextCursor === null ? 'noteTotal' : 'noteMinimum', { count });
}

/** 言葉で探すときだけの条件（言葉・一致のしかた・期間・探すところ）を変える提案 */
const wordRules: readonly RetryRule[] = [
  amountRetry,
  widthRetry,
  ({ q, match }, t) => {
    // 語はそのまま続けて含むところに一致するので、「復旧の手順」では「復旧手順」が見つからない。連続一致では、区切っても続けて探すので変わらない
    // 濁点を分けて書いた文字（NFD）でも、検索と同じ形にそろえてから助詞を見分ける
    const composed = q.normalize('NFC');
    const words = composed.replace(PARTICLE, ' ');
    return words === composed || match === 'literal' || refusedText(words, match) !== null
      ? null
      : { label: t.text('retryWords', { q, words }), change: { q: words } };
  },
  ({ q, match }, t, hasIdentifierTerms) =>
    // ヘッダーの候補では、入力の途中の番号（ERR_4）に続く番号（ERR_42）のノートが見えていたので、もう一度開けるようにする。
    // 連続一致は番号の途中にも一致するので、すべての語に変えると狭くなる。語に分けるときも partial にする
    hasIdentifierTerms && match !== 'partial' && (match !== 'literal' || widensBySplitting(q))
      ? {
          label: t.text('retryPartial', {
            match: t.condition(`match.${match}`),
            partial: t.condition('match.partial'),
          }),
          change: { match: 'partial' },
        }
      : null,
  ({ q, match }, t, hasIdentifierTerms) =>
    match === 'literal' && !hasIdentifierTerms && widensBySplitting(q)
      ? {
          label: t.text('retryMatch', {
            literal: t.condition('match.literal'),
            all: t.condition('match.all'),
          }),
          change: { match: 'all' },
        }
      : null,
  ({ period }, t) =>
    period === undefined
      ? null
      : {
          label: t.text('retryPeriod', {
            period: periodLabel(period, t.condition),
            anyTime: periodLabel(undefined, t.condition),
          }),
          change: { period: undefined },
        },
  ({ target }, t) => {
    // 1 段だけ広げる（タイトルのみからいきなり添付ファイルまで広げない）
    const wider = widerTargets[target];
    return wider === null
      ? null
      : {
          label: t.text('retryTarget', {
            target: t.condition(`target.${target}`),
            wider: t.condition(`target.${wider}`),
          }),
          change: { target: wider },
        };
  },
];

/** 書いた人・タグ・AI 生成を除く絞り込みを 1 つ外す提案 */
const filterRules: readonly RetryRule[] = [
  ({ author }, t) =>
    author ? { label: t.text('retryAuthor', { author }), change: { author: undefined } } : null,
  ({ tag }, t) => (tag ? { label: t.text('retryTag', { tag }), change: { tag: undefined } } : null),
  ({ aiGenerated }, t) =>
    aiGenerated ? { label: t.text('retryAiGenerated'), change: { aiGenerated: undefined } } : null,
];

const retryOf = (
  query: SearchQuery,
  label: string,
  change: Partial<SearchQuery>,
  showsCount?: true,
): SearchRetry => {
  const changed = { ...query, ...change, cursor: undefined };
  return { label, path: searchPath(changed), query: changed, showsCount };
};

/**
 * 検索全体で一致がないとき（lib/list-page.ts の none）に勧める候補。どれもいまの条件から 1 つだけを変え、押すまで条件は変えない。
 * 条件と、言葉に識別子の語があるか（hasIdentifierTerms）だけから決めるので、変えても 0 件のことがある。
 * 結果のページは、候補ごとに検索し、見つかったもの（retryCount）だけを出す。
 * 言葉なしで書いた人・タグで絞った一覧（searchPageStart の filtered）では、ブックマーク内・書いた人・タグ・AI 生成を除く絞り込みのいずれかを外す提案だけを出し、
 * 外すと絞り込みが残らない（言葉も絞り込みもない案内だけのページになる）ものは出さない。
 * 一致のしかたを変えないものは条件を広げるだけなので、おすすめで探していれば、変えたあともおすすめで使える
 */
export function searchRetries(
  query: SearchQuery,
  t: SearchWords,
  hasIdentifierTerms: boolean,
): SearchRetry[] {
  const rules = [retryScope, ...(query.q === '' ? [] : wordRules), ...filterRules];
  return rules.flatMap((rule) => {
    const rewrite = rule(query, t, hasIdentifierTerms);
    if (rewrite === null) return [];
    const retry = retryOf(query, rewrite.label, rewrite.change, rewrite.count);
    return retry.query.q === '' && !retry.query.author && !retry.query.tag ? [] : [retry];
  });
}

/** 語を減らした検索のうち、見つかったものを並べる数 */
const SHORTER_SEARCHES_SHOWN = 3;

/**
 * 2 語以上で 0 件のときに試す、語を減らした検索。どの語が余分かは探した人にも分からないので、外した語か残した語を文に書き、件数とともに勧める。
 * 組ごとに試し、見つかったらあとの組は試さない（試す検索の数は、組ごとに語の数の上限（契約の SEARCH_TERMS_MAX）まで）。
 * 最初の組は 1 語だけを外す。補足の言葉はあとに書くことが多いので、後ろの語を外すものから並べる。次の組は 1 語だけで探し、前の語から並べる。
 * 連続一致は言葉の全体を続けて探すと決めて選ぶものなので、語を減らさず、語に分けて探す提案（searchRetries）に任せる
 */
export function shorterSearches(query: SearchQuery, t: SearchWords): SearchRetry[][] {
  // API と同じく、濁点が分かれた文字をまとめてから語の重複を除く
  const terms = searchTerms(query.q.normalize('NFC'), query.match);
  if (terms.length < 2) return [];
  const retry = (label: string, q: string) =>
    retryOf(query, label, { q, related: undefined }, true);
  const withoutOne = terms
    .map((term, i) => {
      const words = terms.toSpliced(i, 1).join(' ');
      return retry(t.text('retryWithout', { term, words }), words);
    })
    .reverse();
  if (terms.length === 2) return [withoutOne];
  return [withoutOne, terms.map((term) => retry(t.text('retryOnly', { term }), term))];
}

/** shorterSearches の組を順に試し、最初に見つかった組のうち、先の SHORTER_SEARCHES_SHOWN 件。find は、渡した検索のうちノートが見つかるものを返す */
export async function foundShorter<Found>(
  rounds: readonly SearchRetry[][],
  find: (candidates: readonly SearchRetry[]) => Promise<Found[]>,
): Promise<Found[]> {
  for (const candidates of rounds) {
    const found = await find(candidates);
    if (found.length > 0) return found.slice(0, SHORTER_SEARCHES_SHOWN);
  }
  return [];
}

/**
 * 先頭のページの結果ごとに、読み上げる文に足すこと。0 件で続きのあるページと読み込めなかったときは、それぞれの案内を読み上げるので空。
 * 言葉なしで書いた人・タグで絞った一覧（filtered）では、一致ではなく条件に合うと書く
 */
const statusOutcome = (kind: ListPage<unknown>['kind'], filtered: boolean, t: SearchWords) =>
  kind === 'items' || kind === 'none'
    ? t.text(`${filtered ? 'filteredOutcome' : 'outcome'}.${kind}`)
    : '';

/**
 * 検索の結果の先頭のページで、結果が変わったことを読み上げる文（状態のメッセージ）。条件を変えて探し直すと文が変わって読み上げられるよう、
 * 結果を左右する条件（言葉・一致のしかた・探す対象・探すところ・期間・書いた人・タグ・AI 生成を除くか）をすべて書く。
 * 言葉なしで絞った一覧（searchPageStart の filtered）は、書いた人・タグ・AI 生成を除くかと探す範囲を書く
 */
export function searchStatus(
  query: SearchQuery,
  kind: ListPage<unknown>['kind'],
  t: SearchWords,
  hasOtherMatches = false,
): string {
  const joinFilters = (filters: string[]) =>
    filters.reduce((first, second) => t.text('joinFilters', { first, second }));
  const noteFilters = [
    query.author ? t.text('author', { author: query.author }) : null,
    query.tag ? t.text('tag', { tag: query.tag }) : null,
    query.aiGenerated ? t.text('withoutAiGenerated') : null,
  ].filter((filter) => filter !== null);
  if (query.q === '') {
    return t.text('filteredStatus', {
      filters: joinFilters(
        query.scope === 'bookmarks'
          ? [t.condition('scope.bookmarks'), ...noteFilters]
          : noteFilters,
      ),
      outcome: statusOutcome(kind, true, t),
    });
  }
  const filters = [
    query.scope === undefined || query.scope === DEFAULT_SEARCH_SCOPE
      ? null
      : t.condition(`scope.${query.scope}`),
    query.target === 'title' ? t.condition('target.title') : null,
    query.period === undefined ? null : periodLabel(query.period, t.condition),
    ...noteFilters,
  ].filter((filter) => filter !== null);
  // 添付ファイルも含めるのは広げる条件なので、絞った条件とは分けて書く
  const searched = [
    t.text('byMatch', { match: t.condition(`match.${query.match}`) }),
    ...(query.target === 'withAttachments' ? [t.text('includingAttachments')] : []),
    ...(filters.length === 0 ? [] : [t.text('filteredBy', { filters: joinFilters(filters) })]),
  ].reduce((first, second) => t.text('joinSearched', { first, second }));
  return t.text('status', {
    q: query.q,
    searched,
    outcome: hasOtherMatches ? '' : statusOutcome(kind, false, t),
  });
}

/** 言い換えの関連候補の枠の id。提案のリンクは、選んだ言い換えの関連候補を出した検索のこの枠へ移る */
export const RELATED_CANDIDATES_ID = 'related-candidates';

/** 関連候補の枠で探す、言い換えた言葉の検索の結果の上位の数。すべては paraphraseSearchPath の検索で見る */
export const RELATED_CANDIDATES_LIMIT = 5;

/** 言い換えの提案の選択肢。path はその言い換えの関連候補を出した検索のパス、current はいま関連候補に出しているか */
export interface ParaphraseOption {
  label: string;
  path: string;
  current: boolean;
}

/**
 * 検索の応答の言い換えの提案（paraphrases）の選択肢。選ぶと、ほかの条件はそのままで言い換えた言葉を関連候補の枠に出す（related）。
 * 元の検索の結果は変えない。関連候補は先頭のページに出すので、続きの位置は捨てる
 */
export function paraphraseOptions(
  query: SearchQuery,
  paraphrases: readonly SearchParaphrase[],
  t: SearchWords,
): ParaphraseOption[] {
  return paraphrases.map((paraphrase) => ({
    label: t.text('paraphrase', { from: paraphrase.from, to: paraphrase.to }),
    path: `${searchPath({ ...query, related: paraphrase.q, cursor: undefined })}#${RELATED_CANDIDATES_ID}`,
    current: paraphrase.q === query.related,
  }));
}

/** 言い換えた言葉の検索の結果をすべて見るパス。言葉だけを替えてほかの条件を残し、関連候補の選択と続きの位置は捨てる */
export function paraphraseSearchPath(query: SearchQuery, paraphrase: SearchParaphrase): string {
  return searchPath({ ...query, q: paraphrase.q, related: undefined, cursor: undefined });
}

/**
 * 関連候補の枠で読む検索の入力。言葉だけを言い換えた言葉に替え、ほかの条件（一致のしかた・絞り込み・並び順・探すところ・期間・探す範囲）は
 * 元の検索のまま、上位の RELATED_CANDIDATES_LIMIT 件を先頭から読む
 */
export function relatedSearchInput(
  { match, author, tag, sort, target, period, scope, aiGenerated }: SearchQuery,
  paraphrase: SearchParaphrase,
) {
  return {
    q: paraphrase.q,
    match,
    author: author || undefined,
    tag: tag || undefined,
    sort,
    target,
    period,
    scope,
    aiGenerated,
    limit: RELATED_CANDIDATES_LIMIT,
  };
}

/** 言い換えの関連候補の枠に出すもの */
export type RelatedCandidates<T> =
  /** 言い換えた言葉で一致し、元の検索の結果のページにないノート */
  | { kind: 'items'; items: readonly T[] }
  /** 言い換えた言葉にも一致するノートがない */
  | { kind: 'none' }
  /** 言い換えた言葉で一致した上位のノートが、どれも元の検索の結果のページにある */
  | { kind: 'allShown' }
  /** 読み込めなかった */
  | { kind: 'failed' };

/** 言い換えた言葉の検索の結果（読み込めなければ null）から、元の検索の結果のページに出したノート（shownIds）を除いて枠に出すものを決める */
export function relatedCandidates<T extends { id: string }>(
  results: readonly T[] | null,
  shownIds: ReadonlySet<string>,
): RelatedCandidates<T> {
  if (results === null) return { kind: 'failed' };
  if (results.length === 0) return { kind: 'none' };
  const items = results.filter((result) => !shownIds.has(result.id));
  return items.length === 0 ? { kind: 'allShown' } : { kind: 'items', items };
}

/**
 * 関連候補の枠で、出したものを伝える文（読み込めなかったときは再試行の案内が伝える）。元の検索の 0 件（一致するノートはありません）と
 * 区別できるよう、言い換えた言葉と関連候補であることを書く
 */
export function relatedStatus(
  q: string,
  kind: Exclude<RelatedCandidates<unknown>['kind'], 'failed'>,
  t: SearchWords,
): string {
  return t.text(`related.${kind}`, { q });
}
