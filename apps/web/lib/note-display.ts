import {
  type AiGeneratedFilter,
  aiGeneratedFilter,
  DEFAULT_SEARCH_MATCH,
  DEFAULT_SEARCH_SCOPE,
  DEFAULT_SEARCH_SORT,
  DEFAULT_SEARCH_TARGET,
  HYBRID_SEARCH_CONDITIONS,
  hybridSearchable,
  hybridTarget,
  SEARCH_TERMS_MAX,
  type SearchMatch,
  type SearchPeriod,
  type SearchScope,
  type SearchSort,
  type SearchTarget,
  searchMatch,
  searchPeriod,
  searchScope,
  searchSort,
  searchTarget,
  searchTerms,
  searchText,
  tagName,
} from '@knowledge/contract';
import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { FeedItem, Note, NoteComment, NoteSummary } from './api';
import { relativeTime } from './relative-time';

/** 読む画面と書く画面で共通の、ノートの見せ方 */

// サーバーの時間帯によらず日本時間で出す（サーバーとブラウザーで同じ表示にする）
const dateTime = {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Tokyo',
} satisfies Intl.DateTimeFormatOptions;

const formats = {
  ja: new Intl.DateTimeFormat('ja-JP', dateTime),
  en: new Intl.DateTimeFormat('en-US', dateTime),
} satisfies Record<Locale, Intl.DateTimeFormat>;

/**
 * どの画面でも使う、ノートと人の見せ方。画面の言語の言葉と日時の書き方で返す。部品では useNoteWords（async の部品では getNoteWords）で取り、
 * 部品の外の関数には引数で渡す
 */
export function noteWords(t: Words<'NoteWords'>, locale: Locale) {
  type Named = Pick<Note['author'], 'displayName' | 'disabled'>;
  /** 人の表示名。無効になった人は「退職者」 */
  const authorName = (person: Named): string =>
    person.disabled ? t('formerMember') : person.displayName;

  return {
    /** 文言をそのまま引く */
    t,

    /** 画面の言語 */
    locale,

    /** ノートの題。空なら「無題」 */
    displayTitle: (title: string): string => (title.trim() === '' ? t('untitled') : title),

    authorName,

    /** 人の表示名を並べた文 */
    joinNames: (people: readonly Named[]): string =>
      people.map(authorName).join(t('nameSeparator')),

    /** タグの名前を並べた文。名前に空白が入るので、空白ではつながない */
    joinTags: (tags: readonly string[]): string => tags.join(t('tagSeparator')),

    /** 日時（日本時間） */
    formatDateTime: (iso: string): string => `${formats[locale].format(new Date(iso))} JST`,

    /** 一覧のカードに出す、いまからどれだけ前かの短い言い方 */
    relativeTime: (iso: string, now: Date): string => relativeTime(iso, now, t, locale),

    /** ノートの AI 生成の印の説明。付いていなければ null。だれが書いた版かは版の一覧で見る（revisionAiLabel） */
    aiLabel: (note: Pick<Note, 'aiGenerated'>): string | null =>
      note.aiGenerated ? t('aiGenerated') : null,

    /** 書く画面の食い違いと公開の確認で、AI 生成かどうかを出す文 */
    aiGeneratedText: (aiGenerated: boolean): string =>
      t('aiGeneratedValue', { value: aiGenerated ? 'yes' : 'no' }),
  };
}

export type NoteWords = ReturnType<typeof noteWords>;

/** 本文のボタンなどの名前（body-words.ts）と、カード・「概要」・表示できない画像の印を埋めるのに使う言葉。部品では useBodyWords（async の部品では getBodyWords）で取る */
export interface BodyWords {
  note: NoteWords;
  cards: Words<'BodyCards'>;
  body: Words<'BodyWords'>;
  locale: Locale;
}

/**
 * フィードの項目の種類の印。その人のはじめての投稿なら、読んだ人が気づいて反応しやすいよう、新規の代わりにそう書く。update は前に公開した版から足した行と書き換えた行の文字数で決まり（行の一部を直しても行全体を数える）、
 * 末尾への書き足しに限らないので「更新」と呼ぶ
 */
export function feedKindLabel(
  { kind, firstPost }: Pick<FeedItem, 'kind' | 'firstPost'>,
  t: Words<'NoteItem'>,
): string {
  return t(firstPost ? 'firstPost' : kind);
}

/**
 * フィードの項目の版。同じノートが何度か流れても、どの版の公開かを見分けられるようにする。
 * そのあと公開し直していれば、カードの題とタグ（いまの版のもの）と取り違えないよう、開くと読むのはいまの版であることと、その番号を添える
 */
export function feedRevisionLabel(
  { revision, publishedRevision }: Pick<FeedItem, 'revision' | 'publishedRevision'>,
  t: Words<'NoteItem'>,
): string {
  const label = t('revision', { revision });
  return revision === publishedRevision
    ? label
    : t('revisionOutdated', { label, publishedRevision });
}

/** コメントの AI の印。人が書いたコメントなら null */
export function commentAiLabel(
  comment: Pick<NoteComment, 'authorType'>,
  t: Words<'Comments'>,
): string | null {
  return comment.authorType === 'agent' ? t('ai') : null;
}

export interface LikeHint {
  short: string;
  full: string;
}

/**
 * 読む画面のいいねの、だれに届くか（ブックマークと取り違えさせない）。short はボタンの隣に見せ、full は読み上げとポインターを重ねたときに出す。
 * 書いた人が無効（退職者）なら通知しないので、知らせるとは書かない
 */
export function likeHint(
  author: Pick<Note['author'], 'disabled'>,
  own: boolean,
  t: Words<'ReachHints'>,
): LikeHint | null {
  if (own) return null;
  const reach = author.disabled ? 'public' : 'notified';
  return { short: t(`like.${reach}.short`), full: t(`like.${reach}.full`) };
}

/** 読む画面のコメントの欄に書く、だれに届くか。書いた人が無効（退職者）なら知らせるとは書かない（likeHint と同じ） */
export function commentHint(
  author: Pick<Note['author'], 'disabled'>,
  t: Words<'ReachHints'>,
): string {
  return t(author.disabled ? 'comment.public' : 'comment.notified');
}

/** タグのノートの一覧（/tags/{タグ}）のパス */
export function tagPath(tag: string): string {
  return `/tags/${encodeURIComponent(tag)}`;
}

/**
 * ノートのカードを押したときの行き先。公開したことのあるノートは読む画面、まだ公開していないノートは書く画面。
 * まだ公開していないノートが並ぶのは持ち主の一覧だけなので、読む画面を経ずに書き続けられる。
 * 書く画面は下書きを読めない人を読む画面へ移すので、ほかの人が開いても書けはしない
 */
export function noteCardPath(note: Pick<NoteSummary, 'id' | 'published'>): string {
  const path = `/notes/${encodeURIComponent(note.id)}`;
  return note.published ? path : `${path}/edit`;
}

/** 人のページ（その人のノートの一覧）のパス */
export function userPath(handle: string): string {
  return `/users/${encodeURIComponent(handle)}`;
}

/**
 * 画面で新しく探すときの一致のしかた（おすすめ）。どの検索欄（ヘッダー・検索の結果のページ・
 * 人とタグのページ・ブックマーク）も、言葉なしの一覧の検索欄も、これを選んで送る。match のない URL（前からのリンク）は API と同じ既定
 * （連続一致）で開き、URL に match があればそれで開く（searchQueryOf）
 */
export const NEW_SEARCH_MATCH = 'hybrid' satisfies SearchMatch;

/**
 * 画面で新しく探すときの探すところ。おすすめと同じく、言葉のあるところを選ばせずに見つけられるよう、添付ファイルも含める。
 * target のない URL（前からのリンク）は API と同じ既定（タイトルと本文）で開く
 */
export const NEW_SEARCH_TARGET = 'withAttachments' satisfies SearchTarget;

/** 新しいノートの書く画面のパス。title を渡すと題に、tag を渡すとタグに入れて開く */
export function newNotePath({
  title,
  tag,
  dailyDate,
}: {
  title?: string | undefined;
  tag?: string;
  dailyDate?: string;
} = {}): string {
  const query = new URLSearchParams({
    ...(dailyDate && { dailyDate }),
    ...(title && !dailyDate && { title }),
    ...(tag && { tag }),
  });
  return query.size === 0 ? '/notes/new' : `/notes/new?${query}`;
}

/** newNotePath のパスか */
export const isNewNotePath = (path: string): boolean => path.split('?')[0] === newNotePath();

/**
 * 言葉 q を新しく探す検索の結果のページのパス（一致のしかたは NEW_SEARCH_MATCH、探すところは NEW_SEARCH_TARGET、ほかの条件は既定）。ヘッダーの検索で候補を選ばずに
 * Enter で移る「すべての記事から検索」と、言葉を入れる前の検索のページ（q が空）へのリンクで使う
 */
export function newSearchPath(q = ''): string {
  return searchPath({
    q,
    match: NEW_SEARCH_MATCH,
    sort: DEFAULT_SEARCH_SORT,
    target: NEW_SEARCH_TARGET,
  });
}

/**
 * 検索の条件。match は一致のしかた、author は持ち主のユーザー名、tag はタグ、sort は並び順、target は探すところ（タイトルのみか）、
 * period は期間、scope は探す範囲（ブックマーク内か。省けばすべてのノート）。空の条件は付けない。
 * q が空でも author か tag があれば、その条件で絞ったノートの一覧を出す（searchPageStart）。sort・target・period は言葉で探すときだけの条件
 */
export interface SearchQuery {
  q: string;
  /** 条件を持ち回るリンク（絞り込みを外す、次へ、戻り先）で落とさないよう、match・sort・target はいつも渡す */
  match: SearchMatch;
  author?: string | undefined;
  tag?: string | undefined;
  sort: SearchSort;
  target: SearchTarget;
  period?: SearchPeriod | undefined;
  scope?: SearchScope | undefined;
  /** hide なら、AI 生成のノートを除く。これだけでは絞り込みとみなさず、言葉も書いた人もタグもなければ案内だけを出す */
  aiGenerated?: AiGeneratedFilter | undefined;
  /** 言い換えの関連候補に出す言葉（GET /search の paraphrases の q の 1 つ）。選んだときだけ付け、結果の一覧は変えない */
  related?: string | undefined;
  cursor?: string | undefined;
}

type SearchParam = string | string[] | undefined;

/** URL の tag の先頭の印。画面はタグを「#設計」と見せるので、その形のまま打たれても絞れるよう、読むときに 1 つ除く */
const TAG_MARK = /^[#＃]/;

/** URL の tag の値が指すタグ（tagParam の逆）。前後の空白と先頭の印を 1 つ除き、保存するときと同じくそろえる（tagName。大文字と小文字は書かれたまま） */
export function tagOfParam(value: string): string {
  return tagName(value.trim().replace(TAG_MARK, ''));
}

/** tag を URL に載せる値。# で始まるタグ（API・MCP で付けられる）は、読むときに除く印を 1 つ重ねて、同じタグを指すようにする */
export function tagParam(tag: string): string {
  return TAG_MARK.test(tag) ? `#${tag}` : tag;
}

/** URL の値の 1 つめ。前後の空白は除き、なければ空文字 */
const firstOf = (value: SearchParam) =>
  (typeof value === 'string' ? value : (value?.[0] ?? '')).trim();

/**
 * 検索の結果のページの URL の条件を読む。
 * 画面は書いた人を「@alice」、タグを「#設計」と見せるので、その形のまま打たれても絞れるよう先頭の @・#（全角も）を除く（タグは tagOfParam）。
 * タグはタグの表記にして、条件の表示・欄・タグのページへのリンクをタグの一覧の名前にそろえる。
 * match・sort・target がないか知らない値なら、API と同じく既定（前からの URL の一致と並び）にし、period がないか知らない値なら絞らない。
 * scope がないか知らない値なら undefined（すべてのノートで探す）
 */
export function searchQueryOf(params: {
  q?: SearchParam;
  match?: SearchParam;
  author?: SearchParam;
  tag?: SearchParam;
  sort?: SearchParam;
  target?: SearchParam;
  period?: SearchParam;
  scope?: SearchParam;
  aiGenerated?: SearchParam;
  related?: SearchParam;
  cursor?: SearchParam;
}): Required<Omit<SearchQuery, 'period' | 'scope' | 'aiGenerated'>> &
  Pick<SearchQuery, 'period' | 'scope' | 'aiGenerated'> {
  return {
    q: firstOf(params.q),
    match: searchMatch.safeParse(firstOf(params.match)).data ?? DEFAULT_SEARCH_MATCH,
    author: firstOf(params.author)
      .replace(/^[@＠]/, '')
      .trim(),
    tag: tagOfParam(firstOf(params.tag)),
    sort: searchSort.safeParse(firstOf(params.sort)).data ?? DEFAULT_SEARCH_SORT,
    target: searchTarget.safeParse(firstOf(params.target)).data ?? DEFAULT_SEARCH_TARGET,
    period: searchPeriod.safeParse(firstOf(params.period)).data,
    scope: searchScope.safeParse(firstOf(params.scope)).data,
    aiGenerated: aiGeneratedFilter.safeParse(firstOf(params.aiGenerated)).data,
    related: firstOf(params.related),
    cursor: firstOf(params.cursor),
  };
}

/**
 * 検索の結果（/search）のパス。絞り込みとページ送りのリンクで、同じ条件を持ち回る。match・sort・target・scope は既定と違うときだけ付ける。
 * 戻ったときに同じ条件と位置で開き直せるよう、条件はすべて URL に載せる
 */
export function searchPath({
  q,
  match,
  author,
  tag,
  sort,
  target,
  period,
  scope,
  aiGenerated,
  related,
  cursor,
}: SearchQuery): string {
  const params = new URLSearchParams({ q });
  for (const [name, value] of [
    ['match', match === DEFAULT_SEARCH_MATCH ? undefined : match],
    ['author', author],
    ['tag', tag && tagParam(tag)],
    ['sort', sort === DEFAULT_SEARCH_SORT ? undefined : sort],
    ['target', target === DEFAULT_SEARCH_TARGET ? undefined : target],
    ['period', period],
    ['scope', scope === DEFAULT_SEARCH_SCOPE ? undefined : scope],
    ['aiGenerated', aiGenerated],
    ['related', related],
    ['cursor', cursor],
  ] as const) {
    if (value) params.set(name, value);
  }
  return `/search?${params}`;
}

/** おすすめで使えない探すところか並び順を選んだときに探す一致のしかた。おすすめの全文検索と同じ語の照合（すべての語） */
export const FULL_TEXT_MATCH = 'all' satisfies SearchMatch;

/** おすすめで、おすすめで使えない探すところ（タイトルのみ）か並び順（更新順）を選んでいるか（API が断る） */
const hybridUnsupported = (query: SearchQuery) =>
  query.match === 'hybrid' && !hybridSearchable(query);

/**
 * おすすめで使えない探すところか並び順を選んだ検索を、選んだ条件のまま、すべての語で探す検索にする（選んだ条件は黙って変えない）。
 * おすすめで使えるか、ほかの一致のしかたならそのまま
 */
export function fullTextIfUnsupported(query: SearchQuery): SearchQuery {
  return hybridUnsupported(query) ? { ...query, match: FULL_TEXT_MATCH } : query;
}

/** おすすめに戻すときの探すところ。いまの探すところがおすすめで使えればそのまま、使えなければ新しく探すときのもの */
export const hybridReturnTarget = ({ target }: Pick<SearchQuery, 'target'>): SearchTarget =>
  hybridTarget(target) ? target : NEW_SEARCH_TARGET;

/** 言葉・絞り込み・期間・探す範囲はそのままで、探すところと並び順をおすすめで使えるもの（契約の HYBRID_SEARCH_CONDITIONS）に戻して、おすすめで先頭から探すパス */
export function hybridSearchPath(query: SearchQuery): string {
  return searchPath({
    ...query,
    target: hybridReturnTarget(query),
    sort: HYBRID_SEARCH_CONDITIONS.sort,
    match: 'hybrid',
    cursor: undefined,
  });
}

/** 検索の結果のページで、API を呼ぶ前に決めること */
export type SearchPageStart =
  /** 探す言葉も絞り込み（書いた人・タグ）もない。API を呼ばずに案内だけを出す */
  | { kind: 'noQuery' }
  /**
   * 探す言葉はないが、書いた人かタグで絞っている。全文検索ではなく、その条件で絞ったノートの一覧（GET /notes）を出す。
   * query は一致のしかた・並び順・タイトルのみ・期間（言葉で探すときだけの条件）を外し、一致のしかたを新しく探すときの既定
   * （NEW_SEARCH_MATCH）にした条件で、欄・条件の表示・続きのリンクはこれで作る（欄に言葉を入れて探すと新しい検索になる）
   */
  | { kind: 'filtered'; query: SearchQuery }
  /** 言葉が契約の上限より長い（API が断る）。呼ばずに、短くするよう案内する */
  | { kind: 'tooLong' }
  /** すべての語で、語が契約の上限より多い（API が断る）。呼ばずに案内し、同じ言葉と絞り込みで連続一致で探すパスを出す */
  | { kind: 'tooManyTerms'; literalPath: string }
  /**
   * おすすめで、おすすめで使えない探すところか並び順（API が断る）。選んだ条件を黙って変えずに呼ばずに案内し、
   * 選んだ条件のまますべての語で探すパス（fullTextPath）と、おすすめで使える条件に戻しておすすめで探すパス（hybridPath）を出す
   */
  | { kind: 'hybridUnsupported'; fullTextPath: string; hybridPath: string }
  /** API で探す */
  | { kind: 'search' };

/** API が探す言葉を断るわけ。長すぎる（欄からは入れられないので、URL で開いたときだけ起きる）か、すべての語で探すには語が多すぎる */
export type RefusedText = 'tooLong' | 'tooManyTerms';

/** API が断る言葉なら、そのわけ。断らなければ null。長さと語の数え方は API と同じ（契約の searchText と searchTerms） */
export function refusedText(q: string, match: SearchMatch): RefusedText | null {
  const text = searchText.safeParse(q);
  if (!text.success) return 'tooLong';
  // API と同じく、濁点が分かれた文字をまとめてから語の重複を除く。
  return searchTerms(text.data, match).length > SEARCH_TERMS_MAX ? 'tooManyTerms' : null;
}

/** 検索の結果のページで、API を呼ぶ前に決めること。おすすめで使える条件は API と同じ（契約の hybridSearchable） */
export function searchPageStart(query: SearchQuery): SearchPageStart {
  if (query.q === '') {
    if (!query.author && !query.tag) return { kind: 'noQuery' };
    const { q, author, tag } = query;
    return {
      kind: 'filtered',
      query: {
        q,
        scope: query.scope,
        aiGenerated: query.aiGenerated,
        match: NEW_SEARCH_MATCH,
        author,
        tag,
        sort: DEFAULT_SEARCH_SORT,
        target: NEW_SEARCH_TARGET,
      },
    };
  }
  const refused = refusedText(query.q, query.match);
  if (refused === 'tooLong') return { kind: 'tooLong' };
  if (refused === 'tooManyTerms') {
    // 続きの位置（cursor）はほかの一致のしかたの並びのものなので捨てる
    return {
      kind: 'tooManyTerms',
      literalPath: searchPath({ ...query, match: 'literal', cursor: undefined }),
    };
  }
  if (hybridUnsupported(query)) {
    return {
      kind: 'hybridUnsupported',
      fullTextPath: searchPath({ ...query, match: FULL_TEXT_MATCH, cursor: undefined }),
      hybridPath: hybridSearchPath(query),
    };
  }
  return { kind: 'search' };
}
