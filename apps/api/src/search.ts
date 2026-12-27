import { createHash } from 'node:crypto';
import {
  contract,
  dateTimeInput,
  hybridTarget,
  SEARCH_PARAPHRASES_MAX,
  SEARCH_PERIOD_DAYS,
  type searchResult,
  searchTerms,
} from '@knowledge/contract';
import {
  type AttachmentSearch,
  attachmentPath,
  errorKind,
  type HybridCursor,
  type HybridSearchResult,
  hasIdentifierEdge,
  type NoteSearchResult,
  paraphrasesOf,
  type SearchCursor,
  type SemanticSearch,
  SHOWN_MAX,
  searchNotes,
  searchNotesHybrid,
  siteSettings,
  termPattern,
} from '@knowledge/core';
import { getLogger } from '@knowledge/logger';
import { ORPCError } from '@orpc/server';
import { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, currentSemanticSearch, os } from './context.js';
import { cursorCodec } from './cursor.js';
import { notePath, summaryOutputs, type ToSummaryOutput } from './notes.js';
import { matchesWholeIdentifiers } from './search-terms.js';
import { noteUsage } from './usage.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const logger = getLogger(['api', 'search']);

/** cursor に入れる、全文検索の並びの中の位置（中核の SearchCursor） */
const position = z.object({
  titleMatch: z.boolean(),
  outdated: z.boolean(),
  updatedAt: dateTimeInput,
  id: z.guid(),
});

/**
 * 検索の nextCursor の中身。並びの中の位置に、条件の指紋（conditions）と、期間で絞ったときの起点（since。最初のページを読んだ時刻から
 * 決めた時刻）を添える。続きのページは同じ起点で絞るので、読み進めるあいだに時刻が進んでも期間がずれない
 */
const searchCursor = cursorCodec(
  position.extend({
    conditions: z.string(),
    since: dateTimeInput.optional(),
  }),
);

/**
 * 出したノートの ID（UUID）の並びを、URL に載せる cursor が長くならないよう、16 バイトずつつないだ base64url にする。
 * SHOWN_MAX 件までなので、cursor は 3 KB ほどまでに収まる
 */
const noteIds = z
  .string()
  .regex(/^[A-Za-z0-9_-]*$/)
  .transform((packed, ctx) => {
    const bytes = Buffer.from(packed, 'base64url');
    if (bytes.length % 16 !== 0 || bytes.length > 16 * SHOWN_MAX) {
      ctx.addIssue({ code: 'custom', message: '出したノートの ID の並びが正しくない' });
      return z.NEVER;
    }
    return Array.from({ length: bytes.length / 16 }, (_, i) => {
      const hex = bytes.subarray(i * 16, (i + 1) * 16).toString('hex');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    });
  });

/** 出したノートの ID の並びを、noteIds が戻せる形にする */
const packNoteIds = (ids: string[]) =>
  Buffer.from(ids.map((id) => id.replaceAll('-', '')).join(''), 'hex').toString('base64url');

/**
 * おすすめの検索（match が hybrid）の nextCursor の中身。並び（at。中核の HybridCursor）ごとに位置を持つ。fused は統合した並びの
 * うち出したノート（shown）、rest は統合した範囲のあとの全文検索の位置と、そこで除く出したノート（shown）、fulltext は全文検索だけの並びの位置。
 * fused には意味検索の索引の世代を添え、続きを読むときに世代が変わっていれば先頭から読ませる。条件の指紋と期間の起点は、ほかの match の cursor と同じ
 */
const hybridCursor = cursorCodec(
  z.object({
    at: z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('fused'),
        generation: z.string(),
        shown: noteIds,
      }),
      position.extend({ kind: z.literal('rest'), shown: noteIds }),
      position.extend({ kind: z.literal('fulltext') }),
    ]),
    conditions: z.string(),
    since: dateTimeInput.optional(),
  }),
);

/**
 * 結果と並びを決める条件の指紋。cursor を作ったときと違えば、その cursor の位置はいまの並びの位置ではない。
 * 探す語は英字の大文字と小文字を区別せずに探すので、小文字にそろえて比べる（同じ語なら partial と literal は同じ結果になる）。
 * all は識別子の照合が違うので指紋に足す。hybrid は並びが違うので指紋に足し、意味検索で埋め込む q もそのまま足す（語に分けると同じでも、
 * 大小・空白・重ねた語が違えば意味検索の並びが違う）
 */
function conditionsOf(query: {
  q: string;
  terms: string[];
  match: string;
  author?: string | undefined;
  tag?: string | undefined;
  sort: string;
  target: string;
  period?: string | undefined;
  scope: string;
  aiGenerated?: string | undefined;
}): string {
  const { q, terms, match, author, tag, sort, target, period, scope, aiGenerated } = query;
  return createHash('sha256')
    .update(
      JSON.stringify([
        terms.map((term) => term.toLowerCase()),
        author ?? null,
        tag ?? null,
        sort,
        target,
        period ?? null,
        scope,
        ...(match === 'all' ? ['all'] : []),
        ...(match === 'hybrid' ? ['hybrid', q] : []),
        // 省いたときの指紋は、この条件を足す前に渡した cursor と同じにする
        ...(aiGenerated === undefined ? [] : ['aiGenerated', aiGenerated]),
      ]),
    )
    .digest('base64url')
    .slice(0, 16);
}

/** cursor を作ったときと条件が違う */
const conditionsChanged = () =>
  new ORPCError('BAD_REQUEST', {
    message:
      'cursor を作ったときと検索の条件（q・match・author・tag・sort・target・period・scope・aiGenerated）が違います。条件を変えたら cursor を付けずに先頭から読んでください',
  });

/**
 * 送られた cursor を検索の並びの位置と期間の起点に戻す。encodeCursor が作った形でなければ、または作ったときと条件が違えば 400
 */
function decodeCursor(cursor: string, conditions: string): { after: SearchCursor; since?: Date } {
  const decoded = searchCursor.decode(cursor);
  if (decoded.conditions !== conditions) throw conditionsChanged();
  const { since } = decoded;
  return {
    after: positionOf(decoded),
    ...(since !== undefined && { since: new Date(since) }),
  };
}

/** cursor の位置を、全文検索の並びの位置に戻す */
const positionOf = ({
  titleMatch,
  outdated,
  updatedAt,
  id,
}: z.output<typeof position>): SearchCursor => ({
  titleMatch,
  outdated,
  updatedAt: new Date(updatedAt),
  id,
});

/** 全文検索の並びの位置を、cursor の位置にする */
const encodePosition = (after: SearchCursor) => ({
  ...after,
  updatedAt: after.updatedAt.toISOString(),
});

/** おすすめの検索の cursor を、並びの位置と期間の起点に戻す。形が違うか、作ったときと条件が違えば 400 */
function decodeHybridCursor(
  cursor: string,
  conditions: string,
): { at: HybridCursor; since?: Date } {
  const decoded = hybridCursor.decode(cursor);
  if (decoded.conditions !== conditions) throw conditionsChanged();
  const { at, since } = decoded;
  return {
    at: at.kind === 'fused' ? at : { ...at, after: positionOf(at) },
    ...(since !== undefined && { since: new Date(since) }),
  };
}

/** おすすめの検索の並びの位置を、cursor の位置にする */
const encodeHybridPosition = (at: HybridCursor) => {
  if (at.kind === 'fused') return { ...at, shown: packNoteIds(at.shown) };
  const { kind, after } = at;
  if (kind === 'fulltext') return { kind, ...encodePosition(after) };
  return { kind, shown: packNoteIds(at.shown), ...encodePosition(after) };
};

/**
 * 意味検索を使えなかった理由を、運用者が直せるだけの中身でログに書く。検索語と本文は書かない。
 * 意味検索の索引の失敗は、DB の失敗の文に SQL の引数（検索語の埋め込みと識別子）が入るので、エラーの名前と DB のコードだけを書く
 */
function logSemanticUnavailable(semantic: SemanticSearch) {
  if (semantic.status !== 'unavailable') return;
  switch (semantic.reason) {
    case 'embedFailed':
      // TEI の接続口の失敗の文には、入力も応答の本文も入れていない
      logger.warn('検索語を埋め込めなかったので、おすすめの検索を全文検索だけで返した', {
        error: semantic.error,
      });
      return;
    case 'searchFailed':
      logger.error('意味検索の索引を読めなかったので、おすすめの検索を全文検索だけで返した', {
        error: errorKind(semantic.error),
      });
      return;
    case 'notBuilt':
      logger.info(
        '意味検索の索引のいまの世代を作り終えていないので、おすすめの検索を全文検索だけで返した',
      );
      return;
    case 'notConfigured':
    case 'continued':
      // 設定がないのは管理者が選んだこと。続きのページは最初のページで書いた
      return;
  }
}

/** 全文検索で添付ファイルの文字を探せなかったことを、ログに書く */
function logAttachmentsFailed(attachments: AttachmentSearch | null) {
  if (attachments?.status !== 'failed') return;
  logger.error('添付ファイルの文字を含めて探せなかったので、題と本文だけで探した', {
    error: attachments.error,
  });
}

function toSearchResultOutput(
  result: NoteSearchResult | HybridSearchResult,
  toSummary: ToSummaryOutput,
): z.input<typeof searchResult> {
  const { note, revision, coverage } = result;
  const found = {
    ...toSummary(note),
    url: notePath(note.id),
    revision,
    ...('foundBy' in result && { foundBy: result.foundBy }),
  };
  if (result.matchedIn === 'sections') {
    const { excerpts, matchedIn } = result;
    // excerpt だけを読むクライアントには、節ごとの抜粋の 1 つ目を見せる
    return { ...found, excerpt: excerpts[0] ?? '', excerpts, matchedIn, coverage };
  }
  if ('attachments' in result) {
    const { matchedIn } = result;
    const attachments = result.attachments.map((attachment) => ({
      id: attachment.attachmentId,
      filename: attachment.filename,
      url: attachmentPath({ id: attachment.attachmentId, filename: attachment.filename }),
      excerpt: attachment.excerpt,
    }));
    // excerpt だけを読むクライアントには、添付ファイルごとの抜粋の 1 つ目を見せる
    return {
      ...found,
      excerpt: attachments[0]?.excerpt ?? '',
      attachments,
      matchedIn,
      coverage,
    };
  }
  const { excerpt, heading, matchedIn } = result;
  return {
    ...found,
    excerpt,
    // 原文の位置（offset）は中の都合なので返さない
    ...(heading && {
      heading: { depth: heading.depth, text: heading.text, anchor: heading.anchor },
    }),
    matchedIn,
    coverage,
  };
}

/** 検索の結果を応答の形にする。いいねとコメントの数は結果のノートについてまとめて数える */
async function searchResultOutputs(
  deps: Pick<AppDeps, 'likes' | 'comments'>,
  results: (NoteSearchResult | HybridSearchResult)[],
): Promise<z.input<typeof searchResult>[]> {
  const toSummary = await summaryOutputs(
    deps,
    results.map((result) => result.note),
  );
  return results.map((result) => toSearchResultOutput(result, toSummary));
}

/** 検索の入力の形（契約）。言い換えの提案が、q だけを替えた検索の入力として正しいかを確かめる */
const searchInput = contract.search['~orpc'].inputSchema as NonNullable<
  (typeof contract.search)['~orpc']['inputSchema']
>;

/** 検索の手続き */
export function searchRouter(deps: AppDeps) {
  return os.search
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const terms = searchTerms(input.q, input.match);
      const conditions = conditionsOf({ ...input, terms });
      const hybrid = input.match === 'hybrid';
      const wholeIdentifiers = matchesWholeIdentifiers(input.match);
      const decoded =
        input.cursor === undefined
          ? undefined
          : hybrid
            ? decodeHybridCursor(input.cursor, conditions)
            : decodeCursor(input.cursor, conditions);
      // 期間の起点は最初のページを読んだ時刻から決め、続きのページは cursor に添えた起点を使う
      const since =
        input.period === undefined
          ? undefined
          : (decoded?.since ??
            new Date(deps.clock.now().getTime() - SEARCH_PERIOD_DAYS[input.period] * DAY_MS));
      const filters = {
        terms,
        ownerHandle: input.author,
        tag: input.tag,
        updatedSince: since,
        scope: input.scope,
        excludeAiGenerated: input.aiGenerated === 'hide',
        limit: input.limit,
      };
      /** 続きの位置を、条件の指紋と期間の起点を添えた cursor にする */
      const withConditions = <T extends object>(at: T) => ({
        ...at,
        conditions,
        ...(since !== undefined && { since: since.toISOString() }),
      });
      const found = async () => {
        // 使えない探すところ（題だけ）は、契約の検証で断っている
        if (hybrid && hybridTarget(input.target)) {
          const page = await searchNotesHybrid(
            { ...deps, semanticSearch: () => currentSemanticSearch(deps) },
            context.viewer,
            {
              ...filters,
              q: input.q,
              target: input.target,
              at: decoded && 'at' in decoded ? decoded.at : undefined,
            },
          );
          if (page.status === 'rankingChanged') {
            throw new ORPCError('BAD_REQUEST', {
              message:
                'cursor を作ったときと、おすすめの並びを作れる状態が違います（意味検索の索引の世代が変わった、または意味検索を使えなくなった）。cursor を付けずに先頭から読んでください',
            });
          }
          logSemanticUnavailable(page.semanticSearch);
          logAttachmentsFailed(page.attachmentSearch);
          return {
            results: await searchResultOutputs(deps, page.results),
            nextCursor:
              page.next &&
              hybridCursor.encode(withConditions({ at: encodeHybridPosition(page.next) })),
            semanticSearch: page.semanticSearch.status,
            ...(page.semanticSearch.status === 'unavailable' && {
              semanticReason:
                'error' in page.semanticSearch
                  ? ('temporary' as const)
                  : page.semanticSearch.reason,
            }),
            ...(page.attachmentSearch !== null && {
              attachmentSearch: page.attachmentSearch.status,
            }),
          };
        }
        const page = await searchNotes(deps, context.viewer, {
          ...filters,
          wholeIdentifiers,
          target: input.target,
          sort: input.sort,
          after: decoded && 'after' in decoded ? decoded.after : undefined,
        });
        logAttachmentsFailed(page.attachmentSearch);
        return {
          results: await searchResultOutputs(deps, page.results),
          nextCursor: page.next && searchCursor.encode(withConditions(encodePosition(page.next))),
          ...(page.attachmentSearch !== null && { attachmentSearch: page.attachmentSearch.status }),
        };
      };
      const { results, nextCursor, ...marks } = await found();
      // 画面の検索は、入力の途中の候補でも呼ぶので、画面が送る。続きのページは同じ検索なので数えない
      if (context.viewer.kind === 'token' && input.cursor === undefined) {
        await noteUsage(deps, {
          userId: context.viewer.userId,
          channel: context.entry,
          action: { kind: 'search', q: input.q, place: 'token', results: results.length },
        });
      }
      // 辞書の言い換えの提案のうち、ほかの条件を変えずに q だけを替えた検索の入力として正しいもの（長さと、すべての語での語の数が上限の内）を、
      // 辞書の順に上限の数まで。結果には混ぜない
      const { searchParaphrases } = await siteSettings(deps);
      const paraphrases = paraphrasesOf(input.q, searchParaphrases)
        .filter((paraphrase) => searchInput.safeParse({ ...input, q: paraphrase.q }).success)
        .slice(0, SEARCH_PARAPHRASES_MAX);
      const recentUploads =
        context.viewer.kind === 'session' &&
        input.target === 'withAttachments' &&
        input.cursor === undefined
          ? await deps.attachments
              .contentCounts(context.viewer.userId, new Date(deps.clock.now().getTime() - DAY_MS))
              .catch((error: unknown) => {
                logger.warn('添付ファイルの読み取り状況を取得できなかった', { error });
                return undefined;
              })
          : undefined;
      const highlights = terms.map((term) => termPattern(term, wholeIdentifiers));
      return {
        results,
        paraphrases,
        nextCursor,
        highlights,
        // 連続一致でも、語に分けて探し直すと結果が変わるかがわかるよう、一致のしかたによらず空白で区切った語で決める
        hasIdentifierTerms: searchTerms(input.q, 'all').some(hasIdentifierEdge),
        ...(recentUploads && { recentUploads }),
        ...marks,
      };
    });
}
