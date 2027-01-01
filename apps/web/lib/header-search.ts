import {
  NOTE_TITLE_MAX_LENGTH,
  type SearchMatch,
  type TextMatch,
  tagKey,
  tagKeyText,
} from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import type {
  ApiClient,
  AuthorCount,
  BookSummary,
  DraftItem,
  Note,
  SearchResult,
  TagCount,
} from './api';
import { draftsNotListed } from './draft-display';
import { refusedText, tagOfParam } from './note-display';
import type { ReadPosition } from './reading-marks';

export const SUGGESTION_LIMIT = 5;

/**
 * ヘッダーの検索の候補を決めて読む手順。
 * 入力すると記事（GET /search）・自分の下書き（GET /me/drafts の q。検索は公開中の版だけを探すため）・本（GET /books の q。題か紹介文の一致）・タグ（GET /tags を絞る）・人（GET /authors）を分けて出し、何も入れていなければ
 * この端末で最近読んだノートを、読む人の権限で取り直してから出す。
 * 記事の候補は、打つたびに読むので、番号の途中にも一致する全文検索（match=partial）で探す（おすすめは検索語を埋め込むので、打つたびには呼ばない）。
 * 識別子（ERR_42・v1.2 など）の語があれば（応答の hasIdentifierTerms）、おすすめと同じく識別子全体で照合するすべての語（match=all）でも探し、
 * 番号が一致する記事を先に、番号の途中でだけ一致した記事（ERR_420・ERR_42A。入力の途中で役立つ）を「ほかの番号」に分ける。
 * 候補を選ばずに移るすべての記事からの検索は、ほかの画面の検索欄と同じく新しく探すときの既定（おすすめ。note-display.ts の newSearchPath）で探す
 */

/**
 * 打つたびに読む記事の候補の一致のしかた。入力の途中の番号でも見つかるよう、番号の途中にも一致させる。語に分けて探せる語の数を超えると
 * API が断るので、候補だけは連続一致で探す（すべての記事からの検索は、検索の結果のページが語の数の案内を出す）
 */
export function suggestionMatch(q: string): 'partial' | 'literal' {
  return refusedText(q, 'partial') !== null ? 'literal' : 'partial';
}

/** 候補の一群。shown は届いた候補、failed は読み込めなかった（ほかの群とすべての結果への検索はそのまま使える） */
export type SuggestionGroup<T> = { kind: 'shown'; items: T[] } | { kind: 'failed' };

/**
 * 記事の候補。items は先に出す記事、otherNumbers は識別子の語があるとき、番号が一致せず前方などで一致した記事
 * （識別子の語がないか、番号が一致する記事が候補の数より多くて分けられなければ null）。
 * highlights は items の題と抜粋で印を付ける正規表現（検索の応答の highlights）
 */
export type NoteSuggestions =
  | {
      kind: 'shown';
      items: SearchResult[];
      /** 識別子の語があって、番号が一致する記事を分けて探したか。分けて探したら、記事に抜粋を添えて印を付ける */
      numbered: boolean;
      hasMore: boolean;
      otherNumbers: SearchResult[] | null;
      highlights: string[];
    }
  | { kind: 'failed' };

/** 本の候補。hasMore なら、候補の数より多く一致している */
export type BookSuggestions =
  { kind: 'shown'; items: BookSummary[]; hasMore: boolean } | { kind: 'failed' };

/** 記事の候補を読む検索（GET /search）の応答のうち、候補に使うもの */
export type SuggestionPage = Pick<
  Awaited<ReturnType<ApiClient['search']>>,
  'results' | 'hasIdentifierTerms' | 'highlights' | 'nextCursor'
>;

/** 入力した文字 q への候補。q を持たせて、あとの入力への候補と取り違えないようにする */
export interface Suggestions {
  q: string;
  notes: NoteSuggestions;
  /** 自分の下書き。記事の候補にも出ているノートは除く */
  drafts: SuggestionGroup<DraftItem>;
  books: BookSuggestions;
  tags: SuggestionGroup<TagCount>;
  authors: SuggestionGroup<AuthorCount>;
}

/** 候補を読む口。limit 件まで読む */
export interface SuggestionSources {
  search(q: string, match: SearchMatch, limit: number): Promise<SuggestionPage>;
  drafts(q: string, match: TextMatch, limit: number): Promise<DraftItem[]>;
  books(
    q: string,
    match: TextMatch,
    limit: number,
  ): Promise<Pick<Awaited<ReturnType<ApiClient['books']['list']>>, 'books' | 'nextCursor'>>;
  /** タグの一覧（数の多い順）。候補はこれを入力で絞る */
  tags(): Promise<TagCount[]>;
  authors(q: string, limit: number): Promise<AuthorCount[]>;
}

/**
 * タグの一覧のうち、名前に q を含むものを、一覧の並び（数の多い順）のまま limit 件まで。
 * 全角と半角、英字の大文字と小文字を区別しない。前後の空白と先頭の # は除き、# だけなら空
 */
export function matchingTags(tags: TagCount[], q: string, limit: number): TagCount[] {
  const text = tagKeyText(tagKey(tagOfParam(q)));
  // # だけなら探す文字がない（空の文字はどのタグにも含まれるので、すべてを出してしまう）
  if (text === '') return [];
  return tags.filter(({ name }) => tagKeyText(tagKey(name)).includes(text)).slice(0, limit);
}

const group = <T>(result: PromiseSettledResult<T[]>): SuggestionGroup<T> =>
  result.status === 'fulfilled' ? { kind: 'shown', items: result.value } : { kind: 'failed' };

/** 記事・自分の下書き・本・タグ・人の候補を並べて読む。読めなかった群だけを failed にする */
export async function loadSuggestions(
  sources: SuggestionSources,
  q: string,
  limit: number,
): Promise<Suggestions> {
  const [notes, drafts, books, tags, authors] = await Promise.allSettled([
    noteSuggestions(sources, q, limit),
    sources.drafts(q, suggestionMatch(q), limit),
    sources.books(q, suggestionMatch(q), limit),
    sources.tags().then((all) => matchingTags(all, q, limit)),
    sources.authors(q, limit),
  ]);
  const shownNotes: NoteSuggestions =
    notes.status === 'fulfilled' ? notes.value : { kind: 'failed' };
  const listed =
    shownNotes.kind === 'shown' ? [...shownNotes.items, ...(shownNotes.otherNumbers ?? [])] : [];
  const shownDrafts = group(drafts);
  return {
    q,
    notes: shownNotes,
    drafts:
      shownDrafts.kind === 'shown'
        ? { kind: 'shown', items: draftsNotListed(shownDrafts.items, listed) }
        : shownDrafts,
    books:
      books.status === 'fulfilled'
        ? {
            kind: 'shown',
            items: books.value.books,
            hasMore: books.value.nextCursor !== null,
          }
        : { kind: 'failed' },
    tags: group(tags),
    authors: group(authors),
  };
}

/** 記事の候補。識別子の語があれば、すべての語で番号が一致した記事を先にし、ほかを「ほかの番号」に分ける */
async function noteSuggestions(
  sources: SuggestionSources,
  q: string,
  limit: number,
): Promise<NoteSuggestions> {
  const match = suggestionMatch(q);
  const page = await sources.search(q, match, limit);
  if (match === 'literal' || !page.hasIdentifierTerms) {
    return {
      kind: 'shown',
      items: page.results,
      numbered: false,
      hasMore: page.nextCursor !== null,
      otherNumbers: null,
      highlights: page.highlights,
    };
  }
  const exact = await sources.search(q, 'all', limit);
  const ids = new Set(exact.results.map((note) => note.id));
  return {
    kind: 'shown',
    items: exact.results,
    numbered: true,
    hasMore: exact.nextCursor !== null,
    // 番号の途中にも一致させる検索と、番号全体で照合する検索は、題に含むかの決め方が違うので並びも違う。番号が一致する記事が上位の外に
    // あれば、番号の途中にも一致させた上位にあっても見分けられない。番号が一致する記事を読み切ったときだけ、残りをほかの番号の記事にする
    otherNumbers:
      exact.nextCursor === null ? page.results.filter((note) => !ids.has(note.id)) : null,
    highlights: exact.highlights,
  };
}

/** 探した言葉と同じ題のノートが並んでいるか。並んでいれば、それを開けばよいので、その題で書き始めることを勧めない。検索と同じく、濁点の分かれ方の違いは同じ題とみなす */
export const listsTitle = (listed: readonly { title: string }[], q: string): boolean =>
  listed.some((note) => note.title.trim().normalize('NFC') === q.normalize('NFC'));

/**
 * 「『…』を書く」で新しいノートに入れる題（入力した文字）。同じ題の記事か自分の下書きが候補にあれば、それを開けばよいので null。
 * 題の上限より長い入力も null
 */
export function newNoteTitle({ q, notes, drafts }: Suggestions): string | null {
  if (q.length > NOTE_TITLE_MAX_LENGTH) return null;
  const listed = [
    ...(notes.kind === 'shown' ? [...notes.items, ...(notes.otherNumbers ?? [])] : []),
    ...(drafts.kind === 'shown' ? drafts.items : []),
  ];
  return listsTitle(listed, q) ? null : q;
}

/** 一度読めた結果を覚えて使い回す関数を作る。失敗したら覚えず、次に呼んだときに読み直す（検索を開いている間のタグの一覧） */
export function retryAfterFailure<T>(read: () => Promise<T>): () => Promise<T> {
  let kept: Promise<T> | null = null;
  return () => {
    const reading = kept ?? read();
    kept = reading;
    reading.catch(() => {
      if (kept === reading) kept = null;
    });
    return reading;
  };
}

interface Timers {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * 候補の読み込みの段取り。入力が delay ミリ秒止まってから読み、日本語の入力の変換中（composing）は読まない
 * （変換が終わると同じ文字が composing なしで届く）。あとから入力があれば、前に読み始めたものの応答は順序が逆転して
 * 届いても捨てる。前後の空白を除いて空なら、読まずに null を出す
 */
export function suggestionLoader(
  load: (q: string) => Promise<Suggestions>,
  show: (suggestions: Suggestions | null) => void,
  delay: number,
  timers: Timers,
) {
  let latest = 0;
  let timer: unknown = null;
  const cancel = () => {
    latest += 1;
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  return {
    typed(text: string, composing: boolean) {
      cancel();
      if (composing) return;
      const q = text.trim();
      if (q === '') {
        show(null);
        return;
      }
      const call = latest;
      timer = timers.setTimeout(() => {
        timer = null;
        load(q).then(
          (suggestions) => {
            if (call === latest) show(suggestions);
          },
          () => {},
        );
      }, delay);
    },
    /** 検索を閉じた。読みかけの応答も出さない */
    stop: cancel,
  };
}

/**
 * この端末で最近読んだノート（reads は読んだ新しい順）を読む人の権限で取り直し、いま読めるものを同じ順に limit 件まで返す。
 * 読めなくなったもの（非公開・ゴミ箱・ない）は、その前に読んだノートで埋める。確かめられなかったもの（API の不調など）があれば、
 * それを除いて、先の記録までは確かめに行かない
 */
export async function readableRecent(
  reads: ReadPosition[],
  get: (id: string) => Promise<Note>,
  limit: number,
): Promise<Note[]> {
  const notes: Note[] = [];
  for (let from = 0; notes.length < limit && from < reads.length; from += limit) {
    const checked = await Promise.allSettled(
      reads.slice(from, from + limit).map((read) => get(read.noteId)),
    );
    notes.push(...checked.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])));
    if (checked.some((r) => r.status === 'rejected' && !isGone(r.reason))) break;
  }
  return notes.slice(0, limit);
}

const isGone = (error: unknown) => error instanceof ORPCError && error.code === 'NOT_FOUND';
