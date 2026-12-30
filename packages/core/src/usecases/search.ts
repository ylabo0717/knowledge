import { answerCondition } from '../domain/answer-condition.js';
import { attachmentIdsIn, hasWritten, isReadableContentType } from '../domain/attachment.js';
import { embeddingGeneration, embeddingQueryText } from '../domain/embedding.js';
import { fuseRankings, HYBRID_CANDIDATES } from '../domain/hybrid.js';
import { identifiersOnly } from '../domain/identifier.js';
import type { NoteHeading, NoteSummary, Viewer } from '../domain/note.js';
import {
  attachmentFinder,
  composed,
  composedNote,
  matchesSearch,
  type SearchAttachment,
  type SearchEvidence,
  type SearchTarget,
  type SemanticAttachmentEvidence,
  searchEvidence,
  semanticAttachmentEvidence,
  semanticEvidence,
} from '../domain/search.js';
import { type TagKey, tagKey } from '../domain/tag.js';
import { semanticConditionsOf } from '../domain/time-condition.js';
import type {
  AttachmentRepository,
  BookmarkRepository,
  Embedder,
  NoteRepository,
  SearchCursor,
  SearchFilter,
  SearchHit,
  SearchIndex,
  SearchPage,
  SearchQuery,
  SemanticHit,
  SemanticIndex,
} from '../ports/index.js';

/**
 * 検索の操作が使う接続口。ノートの中身は、ノートのモジュールの公開している口（NoteRepository）から、
 * 添付ファイルの情報と文字は、添付のモジュールの公開している口（AttachmentRepository）から読む
 */
export interface SearchDeps {
  notes: NoteRepository;
  search: SearchIndex;
  attachments: Pick<AttachmentRepository, 'findById' | 'findContent' | 'findText'>;
}

/** 探す範囲。all は読めるノートすべて、bookmarks は読む人がブックマークしたノートだけ */
export type SearchScope = 'all' | 'bookmarks';

/**
 * ノートの索引を、ノートの公開中の版に合わせる。ノートがないか、まだ公開していないか、ゴミ箱にあれば索引から外す。
 * 下書きは索引に入れない。公開中の版の本文が使う、中身を読む種類の添付ファイルのうち、
 * アップロードした人が自分で書き入れたもの（isAttachmentListedFor と同じ）を、本文に出てくる順に attachmentIds に入れる
 * （ほかの人の添付ファイルを書いた再利用のノートは、その添付ファイルの文字で一致させない）。
 * 題と本文は、濁点を分けて書いた文字も見た目どおりの語で探せる形にそろえて入れる（composedNote）。
 * イベントの中身ではなくいまの状態を読み直すので、何度呼んでも、どの順に呼んでも、最後に呼んだ時点の状態になる
 */
export async function reindexNote(deps: SearchDeps, noteId: string): Promise<void> {
  const note = await deps.notes.findById(noteId);
  if (note === null || note.deletedAt !== null) return deps.search.remove(noteId);
  const [files, writers] = await Promise.all([
    Promise.all(attachmentIdsIn(note.body).map((id) => deps.attachments.findById(id))),
    deps.notes.listAttachmentWriters(noteId),
  ]);
  const { title, body, headings } = composedNote(note);
  await deps.search.upsert({
    noteId: note.id,
    ownerId: note.owner.id,
    visibility: note.visibility,
    readerIds: [...new Set([...note.readerIds, ...note.coEditorIds])],
    title,
    body,
    headings,
    tagKeys: note.tags.map(tagKey),
    revision: note.revision,
    updatedAt: note.updatedAt,
    outdated: note.status === 'outdated',
    aiGenerated: note.aiGenerated,
    attachmentIds: files.flatMap((file) =>
      file !== null &&
      hasWritten(
        { ownerId: note.owner.id, writers },
        { attachmentId: file.id, writerId: file.uploaderId },
      ) &&
      isReadableContentType(file.contentType)
        ? [file.id]
        : [],
    ),
  });
}

/**
 * 添付ファイルの文字を索引に入れる（中身を読めたイベント attachment.content_read を受けて呼ぶ）。添付のモジュールの口で読み直し、
 * 読み終えて文字のあるものだけを入れる。まだ読んでいない・読めない・文字のない（空白だけの、画像だけの PDF の）ものと、ないファイルは入れない。
 * 文字は、ノートの題と本文と同じ形にそろえる（composed）。取り出した文字は読み直さないので、何度呼んでも同じになる
 */
export async function reindexAttachment(deps: SearchDeps, attachmentId: string): Promise<void> {
  const file = await deps.attachments.findById(attachmentId);
  if (file === null) return;
  const content = await deps.attachments.findContent(file.id);
  if (content?.status !== 'read' || content.textLength === 0) return;
  const text = await deps.attachments.findText(file.id);
  if (text === null) return;
  await deps.search.upsertAttachment({
    attachmentId: file.id,
    filename: file.filename,
    text: composed(text),
  });
}

/** 検索の結果の 1 件。抜粋・節の見出し・一致したところ（SearchEvidence）は、revision の版の題と本文で一致したところから作る */
export type NoteSearchResult = (SearchEvidence | SemanticAttachmentEvidence) & {
  /** ノートのいまの見出し */
  note: NoteSummary;
  /** 抜粋を作った公開中の版の番号 */
  revision: number;
};

/** target が withAttachments のとき、添付ファイルの文字も探せたか。failed なら、題と本文だけで探し直した結果を返した */
export type AttachmentSearch = { status: 'searched' } | { status: 'failed'; error: unknown };

export interface NoteSearchPage {
  results: NoteSearchResult[];
  /** 続きがあれば、このページの最後のノートの位置。なければ null */
  next: SearchCursor | null;
  /** target が withAttachments なら、添付ファイルの文字も探せたか。ほかの target では null */
  attachmentSearch: AttachmentSearch | null;
}

/**
 * ノートの全文検索（GET /search）。探すのは公開中の版の内容だけ。返すのは公開ノート・viewer 本人の非公開ノート・viewer が読める人に指定されたノートで、ゴミ箱のノートは含めない。
 * 管理者でも他人の非公開ノートは返さない（一覧と同じ isListedFor）。
 * scope が bookmarks なら、viewer 本人がブックマークしたノートの ID の中に索引を絞ってから探す（ページを切る前に絞る。省けば all）。
 * ブックマークは反応のモジュールのものなので、索引の表をつながず、ID の集合で渡す。
 * 索引はイベントから作るので遅れることがある。見出しはノートのいまの状態で読み直し、いまは並べないノートは除く。
 * 索引に入れた版がいまの公開中の版と違うノートは、公開中の版の本文をまとめて 1 回で読み直し、公開中の版が一致するものだけを
 * その本文の抜粋と節の見出しで返す（古い版の抜粋や節を新しい題と並べない）。そのため、続きがあっても limit 件より少なく返すことがある。
 * 一致を確かめ直すときも、根拠を作るときも、索引と同じ語（query.terms）を使い、題だけで探すなら題だけで確かめ直す。
 * タグの絞り込みは、大文字と小文字などの表記の違いを区別しない（tagKey）。
 * target が withAttachments なら、添付ファイルの名前か文字でも探す。添付ファイルは、アップロードした人が自分で書き入れた、公開中の版の本文にあるもの（索引の
 * attachmentIds）だけなので、ノートが読む人に並べば、そのファイルも同じ人が読める。
 * 索引の版が古いノートは、いまの公開中の版の本文にある添付ファイルだけで確かめ直す。添付ファイルを含めた探し方が失敗したら、題と本文だけで探し直す
 */
export async function searchNotes(
  deps: Pick<SearchDeps, 'notes' | 'search'> & { bookmarks: Pick<BookmarkRepository, 'noteIdsOf'> },
  viewer: Viewer,
  {
    scope = 'all',
    ...query
  }: Omit<SearchQuery, keyof SearchFilter> & SearchConditions & { scope?: SearchScope },
): Promise<NoteSearchPage> {
  const filter = await filterOf(deps, viewer, query, scope);
  const { page, attachmentSearch } = await searchIndex(deps, { ...query, ...filter });
  const summaries = await deps.notes.findSummaries(
    page.hits.map((hit) => hit.noteId),
    viewer.userId,
  );
  return {
    results: await verifiedResults(deps, viewer, page.hits, { ...query, ...filter }, summaries),
    next: page.next,
    attachmentSearch,
  };
}

/** 送られた絞り込み。tag は書かれたままの表記 */
export type SearchConditions = Pick<
  SearchFilter,
  'ownerHandle' | 'updatedSince' | 'excludeAiGenerated'
> & {
  tag?: string;
};

/**
 * 読む人と条件の絞り込み（SearchFilter）。タグは鍵にし（表記の違いを区別しない）、scope が bookmarks なら viewer 本人がブックマークした
 * ノートの ID の集合で絞る（ブックマークは反応のモジュールのものなので、索引の表をつながず、ID の集合で渡す）
 */
async function filterOf(
  deps: { bookmarks: Pick<BookmarkRepository, 'noteIdsOf'> },
  viewer: Viewer,
  query: SearchConditions,
  scope: SearchScope,
): Promise<SearchFilter & { tag: TagKey | undefined }> {
  const noteIds = scope === 'bookmarks' ? await deps.bookmarks.noteIdsOf(viewer.userId) : undefined;
  return {
    readableBy: viewer.userId,
    ...(query.ownerHandle !== undefined && { ownerHandle: query.ownerHandle }),
    // 書かれたままの表記（SearchConditions の tag）に重ねても必ず置き換わるよう、なくてもいつも入れる
    tag: query.tag === undefined ? undefined : tagKey(query.tag),
    ...(query.updatedSince !== undefined && { updatedSince: query.updatedSince }),
    ...(noteIds !== undefined && { noteIds }),
    ...(query.excludeAiGenerated && { excludeAiGenerated: true }),
  };
}

/**
 * 索引で見つけたノート（hits）を、ノートのいまの見出し（summaries。いま読む人に並べるものだけ）と公開中の版で確かめ直し、hits の順に
 * 結果にする。いまは並べないノートは除く。索引に入れた版がいまの公開中の版と違うノートだけ、公開中の版の本文をまとめて 1 回で読み直し、
 * 公開中の版が一致するものだけをその本文の抜粋と節の見出しで返す（古い版の抜粋や節を新しい題と並べない）。
 * excludeAiGenerated なら、公開し直して印が付いたのに索引がまだ古いノートも除く。
 * 確かめ直すときも根拠を作るときも、索引と同じ語・探すところ・識別子の照合（query）を使う
 */
async function verifiedResults(
  deps: Pick<SearchDeps, 'notes'>,
  viewer: Viewer,
  hits: readonly SearchHit[],
  query: Pick<SearchQuery, 'terms' | 'target' | 'tag' | 'wholeIdentifiers' | 'excludeAiGenerated'>,
  summaries: readonly NoteSummary[],
): Promise<NoteSearchResult[]> {
  const wholeIdentifiers = query.wholeIdentifiers ?? false;
  const files = attachmentFinder(wholeIdentifiers);
  const byId = new Map(summaries.map((s) => [s.id, s]));
  const staleIds = hits
    .filter((hit) => {
      const revision = byId.get(hit.noteId)?.revision;
      return revision !== undefined && revision !== hit.revision;
    })
    .map((hit) => hit.noteId);
  const republished =
    staleIds.length === 0 ? [] : await deps.notes.findPublishedBodies(staleIds, viewer.userId);
  const bodies = new Map(republished.map((b) => [b.id, b]));
  /** 抜粋と節の見出しは、同じ版の題・本文・見出しと、その版の本文にある添付ファイルから作る（見出しを読んだノートの題は、その版のもの） */
  const resultOf = (
    note: NoteSummary,
    published: { revision: number; body: string; headings: NoteHeading[] },
    attachments: readonly SearchAttachment[],
  ): NoteSearchResult => ({
    note,
    ...searchEvidence({ ...published, title: note.title }, query.terms, attachments, {
      wholeIdentifiers,
      files,
    }),
    revision: published.revision,
  });
  return hits.flatMap((hit) => {
    const note = byId.get(hit.noteId);
    if (note === undefined) return [];
    if (query.excludeAiGenerated && note.aiGenerated) return [];
    if (note.revision === hit.revision) return [resultOf(note, hit, hit.attachments)];
    const published = bodies.get(hit.noteId);
    // 見出しを読んだあとにまた公開されたら、題と本文の版がそろわないので返さない
    if (published?.revision !== note.revision) return [];
    // 索引の添付ファイルのうち、いまの公開中の版の本文にもあるものだけで確かめる（差し替えて外した添付ファイルでは一致させない）
    const inBody = new Set(attachmentIdsIn(published.body));
    const attachments = hit.attachments.filter((attachment) => inBody.has(attachment.attachmentId));
    if (!matchesSearch({ ...note, body: published.body, attachments }, query, files)) return [];
    return [resultOf(note, published, attachments)];
  });
}

/**
 * 索引を探す。target が withAttachments で添付ファイルを含めた探し方が失敗したら、題と本文だけ（any）で探し直し、失敗したことを添える
 * （添付ファイルのために本文の検索を止めない）。続きの位置は target によらず同じ並びのものなので、そのまま使える
 */
async function searchIndex(
  deps: Pick<SearchDeps, 'search'>,
  query: SearchQuery,
): Promise<{ page: SearchPage; attachmentSearch: AttachmentSearch | null }> {
  if (query.target !== 'withAttachments')
    return { page: await deps.search.search(query), attachmentSearch: null };
  try {
    return { page: await deps.search.search(query), attachmentSearch: { status: 'searched' } };
  } catch (error) {
    return {
      page: await deps.search.search({ ...query, target: 'any' }),
      attachmentSearch: { status: 'failed', error },
    };
  }
}

/** おすすめの検索の結果の 1 件。foundBy は、統合した候補（経路ごとの上位 HYBRID_CANDIDATES 件）のどちらの経路で見つけたか */
export type HybridSearchResult = NoteSearchResult & { foundBy: 'fulltext' | 'semantic' | 'both' };

/** おすすめの検索の続きの位置に入れる、出したノートの数の上限。統合した並び（経路ごとに HYBRID_CANDIDATES 件）が収まる */
export const SHOWN_MAX = 2 * HYBRID_CANDIDATES;

/**
 * おすすめの検索の続きの位置。並びごとに分ける。
 * fused: 全文検索と意味検索（generation の世代）の候補を統合した並びの、まだ出していない（shown にない）ノートから。何件目からと
 * 持たないのは、読むあいだに前のページのノートが並びから抜けても（ブックマークを外した・非公開にされた）、残りを飛ばさないため。
 * rest: 統合した範囲を読み終えたあとの、全文検索の並びの after より後ろの、まだ出していない（shown にない）ノートから。意味検索は使わない。
 * fulltext: 意味検索を使わない並び（識別子だけの言葉か、最初のページで意味検索を使えなかった）の after より後ろから。
 * shown は、cursor が URL に収まるよう SHOWN_MAX 件まで
 */
export type HybridCursor =
  | { kind: 'fused'; generation: string; shown: string[] }
  | { kind: 'rest'; shown: string[]; after: SearchCursor }
  | { kind: 'fulltext'; after: SearchCursor };

/**
 * おすすめの検索で、意味検索を使えたか。searched: 意味検索の候補も並びに使った。skipped: 識別子だけの言葉なので意味検索をしなかった
 * （識別子は文字列の一致を優先する）。unavailable: 意味検索を使えず、全文検索だけで並べた。理由（reason）は、notConfigured が設定がない、
 * notBuilt がいまの世代を作り終えていない、continued が最初のページを全文検索だけで並べた続き、embedFailed・searchFailed が
 * 検索語の埋め込み・意味検索の索引の失敗（error）
 */
export type SemanticSearch =
  | { status: 'searched' | 'skipped' }
  | { status: 'unavailable'; reason: 'notConfigured' | 'notBuilt' | 'continued' }
  | { status: 'unavailable'; reason: 'embedFailed' | 'searchFailed'; error: unknown };

/**
 * おすすめの検索の 1 ページ。rankingChanged は、続きの位置（at）を作った並びをいまは作れない（意味検索の世代が変わった、
 * 意味検索を使えなくなった）ので、先頭から読み直す
 */
export type HybridSearchPage =
  | {
      status: 'found';
      results: HybridSearchResult[];
      next: HybridCursor | null;
      semanticSearch: SemanticSearch;
      /** 全文検索で添付ファイルの文字も探せたか。target が any なら null */
      attachmentSearch: AttachmentSearch | null;
    }
  | { status: 'rankingChanged' };

/** おすすめの検索が意味検索に使う接続口。検索語を埋め込む Embedder の世代（embeddingGeneration）の索引を探す */
export interface SemanticSearchDeps {
  index: Pick<SemanticIndex, 'search' | 'generationBuiltAt'>;
  embedder: Embedder;
  /**
   * 意味検索で使う節の、検索語とのコサイン類似度の下限。下限より遠い節は順位に使わない（関連の薄いノートで一覧を埋めない）。
   * 類似度の分かれ方はモデルで違うので、モデルと一緒に設定で決める（ruri-v3-130m の値は deploy/README.md の「意味検索」、決め方は .claude/skills/verify-knowledge/features/semantic-index.md の「本物のモデル」）
   */
  minSimilarity: number;
}

/**
 * おすすめの検索（GET /search の match が hybrid）。全文検索（題と本文の、すべての語の照合。題を含むもの、
 * 書いた人が古いとしていないものから、更新日時の新しい順）と意味検索（検索語の埋め込みに近い節。ノートごとに一番近い節。書いた人が古いとしたノートは少し後ろ）の上位 HYBRID_CANDIDATES 件ずつを並行して取り、
 * いまの見出しと公開中の版で確かめ直してから（読めなくなったノートと古い版の節は順位に使わない）、RRF（fuseRankings）で 1 つの並びにして
 * limit 件ずつ返す。統合した範囲を読み終えたら、全文検索の続き（上位の外）を、統合した並びに出したノートを除いて返す。
 * 絞り込み（読む人・持ち主・タグ・期間・ブックマーク・AI 生成の印）は両方の経路で上限を切る前に行う。言葉の識別子（ERR_42・v1.2 など）は、全文検索では
 * 識別子全体で照合し（wholeIdentifiers）、意味検索ではその識別子を含む節だけを使う。言葉が識別子だけなら埋め込みを作らず、全文検索だけにする。
 * 意味検索を使えなければ（設定がない・世代を作り終えていない・埋め込みや索引の失敗）、同じ絞り込みと識別子の照合のまま全文検索だけで返し、
 * semanticSearch に理由を添える。target が withAttachments なら、どちらの経路も添付ファイルの文字を含めて探す。続きのページは最初のページと同じ並びで読み、その並びを作れなければ rankingChanged
 */
export async function searchNotesHybrid(
  deps: Pick<SearchDeps, 'notes' | 'search'> & {
    bookmarks: Pick<BookmarkRepository, 'noteIdsOf'>;
    /** いまの意味検索の設定を読む。設定がなければ undefined。使わない検索（識別子だけなど）では読まない */
    semanticSearch: () => Promise<SemanticSearchDeps | undefined>;
  },
  viewer: Viewer,
  {
    q,
    terms,
    target,
    scope = 'all',
    at,
    limit,
    ...conditions
  }: Pick<SearchQuery, 'terms' | 'limit'> &
    SearchConditions & {
      /** 探した言葉（意味検索で埋め込む。terms は q を分けた語） */
      q: string;
      target: Exclude<SearchTarget, 'title'>;
      scope?: SearchScope;
      at?: HybridCursor;
    },
): Promise<HybridSearchPage> {
  const fulltext = {
    ...conditions,
    terms,
    target,
    sort: 'relevance',
    wholeIdentifiers: true,
  } as const;
  /** 意味検索を使わず、全文検索だけの並びを after より後ろから読む */
  const fulltextOnly = async (
    semanticSearch: SemanticSearch,
    after?: SearchCursor,
  ): Promise<HybridSearchPage> => {
    const page = await searchNotes(deps, viewer, { ...fulltext, scope, after, limit });
    return {
      status: 'found',
      results: page.results.map((result) => ({ ...result, foundBy: 'fulltext' })),
      next: page.next && { kind: 'fulltext', after: page.next },
      semanticSearch,
      attachmentSearch: page.attachmentSearch,
    };
  };
  const onlyIdentifiers = identifiersOnly(terms);
  if (at?.kind === 'fulltext') {
    return fulltextOnly(
      onlyIdentifiers ? { status: 'skipped' } : { status: 'unavailable', reason: 'continued' },
      at.after,
    );
  }
  if (at?.kind === 'rest') {
    const page = await searchNotes(deps, viewer, {
      ...fulltext,
      scope,
      after: at.after,
      limit,
    });
    return {
      status: 'found',
      // 全文検索の上位の外のノートのうち、意味検索の候補として統合した並びに出したものは除く
      results: page.results
        .filter((result) => !at.shown.includes(result.note.id))
        .map((result) => ({ ...result, foundBy: 'fulltext' })),
      next: page.next && { ...at, after: page.next },
      semanticSearch: { status: 'searched' },
      attachmentSearch: page.attachmentSearch,
    };
  }
  const semantic = onlyIdentifiers ? undefined : await deps.semanticSearch();
  if (semantic === undefined) {
    if (at !== undefined) return { status: 'rankingChanged' };
    return fulltextOnly(
      onlyIdentifiers ? { status: 'skipped' } : { status: 'unavailable', reason: 'notConfigured' },
    );
  }
  const generation = embeddingGeneration(semantic.embedder.model).id;
  if (at !== undefined && at.generation !== generation) return { status: 'rankingChanged' };
  const filter = await filterOf(deps, viewer, conditions, scope);
  const [{ page: found, attachmentSearch }, near] = await Promise.all([
    searchIndex(deps, { ...fulltext, ...filter, limit: HYBRID_CANDIDATES }),
    semanticHits(semantic, generation, q, filter, target === 'withAttachments'),
  ]);
  if (near.status === 'unavailable') {
    return at === undefined ? fulltextOnly(near) : { status: 'rankingChanged' };
  }
  const summaries = await deps.notes.findSummaries(
    [...new Set([...found.hits, ...near.hits].map((hit) => hit.noteId))],
    viewer.userId,
  );
  const lexical = await verifiedResults(
    deps,
    viewer,
    found.hits,
    { ...fulltext, ...filter },
    summaries,
  );
  const listed = new Map(summaries.map((s) => [s.id, s]));
  const byFulltext = new Map(lexical.map((result) => [result.note.id, result]));
  const supports = answerCondition(q);
  // 意味検索の節は、いまの公開中の版のものだけを使う（古い版の節を根拠にしない。新しい版の埋め込みができるまでは全文検索だけで見つける）
  const semanticResults: NoteSearchResult[] = near.hits.flatMap((hit) => {
    const note = listed.get(hit.noteId);
    if (note?.revision !== hit.revision) return [];
    if (filter.excludeAiGenerated && note.aiGenerated) return [];
    if (supports && !byFulltext.has(hit.noteId)) {
      const section =
        'attachment' in hit ? hit.attachment.text : hit.body.slice(hit.chunk.start, hit.chunk.end);
      if (!supports(section)) return [];
    }
    const evidence =
      'attachment' in hit
        ? semanticAttachmentEvidence(hit.attachment)
        : semanticEvidence(hit, hit.chunk);
    return [{ note, revision: hit.revision, ...evidence }];
  });
  const bySemantic = new Map(semanticResults.map((result) => [result.note.id, result]));
  const ranked = fuseRankings(
    [...byFulltext.keys()],
    semanticResults.map(({ note }) => ({ noteId: note.id, outdated: note.status === 'outdated' })),
  ).flatMap((rank): HybridSearchResult[] => {
    const lexicalResult = byFulltext.get(rank.noteId);
    if (lexicalResult !== undefined) {
      // 両方で見つけたら、文字の一致がある全文検索の根拠を見せる
      return [{ ...lexicalResult, foundBy: rank.semantic === null ? 'fulltext' : 'both' }];
    }
    const semanticResult = bySemantic.get(rank.noteId);
    return semanticResult === undefined ? [] : [{ ...semanticResult, foundBy: 'semantic' }];
  });
  const unread = ranked.filter((result) => !at?.shown.includes(result.note.id));
  const results = unread.slice(0, limit);
  const read = [...(at?.shown ?? []), ...results.map((result) => result.note.id)];
  const inRanking = new Set(ranked.map((result) => result.note.id));
  // 並びにあるノートを先に残す。並びから抜けたノートも、候補から押し出されただけなら続きにまた当たるので、収まる分は残す
  const shown = [
    ...read.filter((id) => inRanking.has(id)),
    ...read.filter((id) => !inRanking.has(id)),
  ].slice(0, SHOWN_MAX);
  // 全文検索の上位にあるノートは after より前なので、統合した並びのあとの続きには出ない
  const before = new Set(found.hits.map((hit) => hit.noteId));
  return {
    status: 'found',
    results,
    next:
      limit < unread.length
        ? { kind: 'fused', generation, shown }
        : found.next && {
            kind: 'rest',
            shown: shown.filter((id) => !before.has(id)),
            after: found.next,
          },
    semanticSearch: { status: 'searched' },
    attachmentSearch,
  };
}

/**
 * 意味検索の候補。いまの世代を作り終えていれば、検索語を 1 回埋め込み、同じ絞り込みで、q の識別子を含み日付・期間の条件に合う節
 * （time-condition.ts）だけから、近い順に HYBRID_CANDIDATES 件のノートを探す（類似度が設定の下限 minSimilarity より小さい節は使わない）。使えなければその理由
 */
async function semanticHits(
  semantic: SemanticSearchDeps,
  generation: string,
  q: string,
  filter: SearchFilter,
  withAttachments: boolean,
): Promise<
  { status: 'searched'; hits: SemanticHit[] } | Extract<SemanticSearch, { status: 'unavailable' }>
> {
  try {
    if ((await semantic.index.generationBuiltAt(generation)) === null) {
      return { status: 'unavailable', reason: 'notBuilt' };
    }
  } catch (error) {
    return { status: 'unavailable', reason: 'searchFailed', error };
  }
  let vector: number[] | undefined;
  try {
    [vector] = await semantic.embedder.embed([embeddingQueryText(q)]);
  } catch (error) {
    return { status: 'unavailable', reason: 'embedFailed', error };
  }
  if (vector === undefined) {
    return {
      status: 'unavailable',
      reason: 'embedFailed',
      error: new Error('埋め込みが返らなかった'),
    };
  }
  try {
    const hits = await semantic.index.search({
      ...filter,
      generation,
      vector,
      minSimilarity: semantic.minSimilarity,
      ...semanticConditionsOf(q),
      withAttachments,
      limit: HYBRID_CANDIDATES,
    });
    return { status: 'searched', hits };
  } catch (error) {
    return { status: 'unavailable', reason: 'searchFailed', error };
  }
}
