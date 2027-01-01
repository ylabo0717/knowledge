import type { BodyRange } from '../domain/markup.js';
import { canReadDraft, type NoteDraft, type SessionViewer } from '../domain/note.js';
import {
  type CurrentReviewState,
  isReviewable,
  manuscriptOf,
  REVIEW_TTL_MS,
  type Review,
  type ReviewFailure,
  reviewStateAt,
  scopeIn,
  withLf,
} from '../domain/review.js';
import {
  hasDirectionMarks,
  isFromAi,
  isSameSender,
  isSuggestedText,
  OPEN_SUGGESTIONS_MAX,
  type ParsedBody,
  type RemarkSuggestion,
  type Suggestion,
  type SuggestionContent,
  type TextSuggestion,
  targetOf,
} from '../domain/suggestion.js';
import type {
  GrantedReview,
  MarkdownRenderer,
  NoteRepository,
  ReviewFinish,
  ReviewRepository,
  SuggestionRepository,
} from '../ports/index.js';
import { getDraft, type NoteDeps } from './notes.js';
import { openCounter, parse, replaced } from './suggestion-drafting.js';

/**
 * 書き手が編集画面から、自分の PC の AI に頼むレビュー。頼む・様子を見る・取り消すのは画面のログインだけ、原稿を読んで結果を届けるのは、
 * 頼んだときに渡した秘密の値だけ。結果は下書きを変えず、修正提案として書き手に 1 件ずつ決めてもらう
 */

interface ReviewDeps extends Pick<NoteDeps, 'notes' | 'ids' | 'clock'> {
  reviews: ReviewRepository;
  suggestions: Pick<SuggestionRepository, 'listOpen'>;
  markdown: MarkdownRenderer;
}

/** いまの状態を付けた依頼 */
export type CurrentReview = Omit<Review, 'state'> & { state: CurrentReviewState };

const current = (
  { clock }: Pick<ReviewDeps, 'clock'>,
  review: Review | null,
): CurrentReview | null => review && { ...review, state: reviewStateAt(review, clock.now()) };

/** 頼むときに書き手が選ぶもの */
export type NewReviewInput = Pick<Review, 'agent' | 'focus' | 'instruction' | 'scope'>;

export type StartReviewResult =
  /** secret は、この依頼だけに使える秘密の値。ここで一度だけ返す */
  | { kind: 'started'; review: CurrentReview; secret: string }
  | { kind: 'not_found' }
  | { kind: 'conflict'; current: NoteDraft }
  /** 範囲が本文の外か、空か空白だけか、2 つ分の字の途中で切れている */
  | { kind: 'scope_invalid' }
  /** 段落を読み取れない。結果を案にできないので、AI に送る前に断る */
  | { kind: 'too_complex' }
  | { kind: 'too_many' };

/**
 * レビューを頼む（POST /notes/{id}/reviews）。見ている下書き（expectedVersion）の本文を写して預かり、下書きは変えない。
 * 同じノートで前に頼んで終わっていないものは取り消す（応答が届かずに頼み直しても、2 つ動かない）
 */
export async function startReview(
  deps: ReviewDeps,
  viewer: SessionViewer,
  noteId: string,
  expectedVersion: number,
  { agent, focus, instruction, scope }: NewReviewInput,
): Promise<StartReviewResult> {
  const draft = await getDraft(deps, viewer, noteId);
  if (draft === null) return { kind: 'not_found' };
  if (draft.version !== expectedVersion) return { kind: 'conflict', current: draft };
  const { body } = draft;
  if (!isReviewable(body, scope)) return { kind: 'scope_invalid' };
  if ((await parse(deps, viewer, body)) === null) return { kind: 'too_complex' };
  const count = await openCounter(deps, viewer, noteId);
  if (count(fromAi(await deps.suggestions.listOpen(noteId, null))) >= OPEN_SUGGESTIONS_MAX) {
    return { kind: 'too_many' };
  }

  const started = await deps.reviews.start<{ kind: 'not_found' | 'conflict' }>(noteId, (note) => {
    if (note === null || !canReadDraft(note, viewer)) return { kind: 'not_found' };
    // 版が同じなら、読んだ本文のまま
    if (note.version !== expectedVersion) return { kind: 'conflict' };
    const createdAt = deps.clock.now();
    return {
      id: deps.ids.newId(),
      requesterId: viewer.userId,
      agent,
      focus,
      instruction,
      baseVersion: expectedVersion,
      scope,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + REVIEW_TTL_MS),
      body,
    };
  });
  if ('review' in started) return { kind: 'started', ...started };
  if (started.kind === 'not_found') return { kind: 'not_found' };
  const now = await getDraft(deps, viewer, noteId);
  return now === null ? { kind: 'not_found' } : { kind: 'conflict', current: now };
}

const fromAi = (suggestions: readonly Suggestion[]) =>
  suggestions.filter(({ origin }) => isFromAi(origin));

/** 自分がこのノートで頼んだ、いちばん新しいレビュー（GET /notes/{id}/review）。頼んでいなければ null。下書きを読めなければ not_found */
export async function latestReview(
  deps: { notes: Pick<NoteRepository, 'findDraftHead'> } & Pick<ReviewDeps, 'reviews' | 'clock'>,
  viewer: SessionViewer,
  noteId: string,
): Promise<{ kind: 'found'; review: CurrentReview | null } | { kind: 'not_found' }> {
  if (!(await readsDraft(deps, viewer, noteId))) return { kind: 'not_found' };
  const review = await deps.reviews.findLatest(noteId, viewer.userId);
  return { kind: 'found', review: current(deps, review) };
}

/** 自分が頼んだレビューを取り消す（POST /notes/{id}/reviews/{reviewId}/cancel）。もう終わっていれば、変えずにいまの依頼を返す */
export async function cancelReview(
  deps: { notes: Pick<NoteRepository, 'findDraftHead'> } & Pick<ReviewDeps, 'reviews' | 'clock'>,
  viewer: SessionViewer,
  noteId: string,
  id: string,
): Promise<CurrentReview | null> {
  if (!(await readsDraft(deps, viewer, noteId))) return null;
  return current(deps, await deps.reviews.cancel(noteId, viewer.userId, id, deps.clock.now()));
}

async function readsDraft(
  { notes }: { notes: Pick<NoteRepository, 'findDraftHead'> },
  viewer: SessionViewer,
  noteId: string,
): Promise<boolean> {
  const head = await notes.findDraftHead(noteId);
  return head !== null && canReadDraft(head, viewer);
}

/** 秘密の値で認めた、依頼 1 つだけの権限。頼んだ人の権限は持たない */
export type ReviewGrant = Pick<GrantedReview, 'review' | 'body'>;

/**
 * 秘密の値が、その依頼（reviewId）のものか。頼んだ人が無効でなく、いまもその下書きを読めることを、使うたびに確かめ直す
 * （頼んだあとで共同編集者を外れた人や、ゴミ箱に入れたノートの原稿を渡さず、案も足さない）
 */
export async function authorizeReview(
  deps: { notes: Pick<NoteRepository, 'findDraftHead'> } & Pick<ReviewDeps, 'reviews'>,
  secret: string,
  reviewId: string,
): Promise<{ kind: 'granted'; grant: ReviewGrant } | { kind: 'unauthorized' | 'not_found' }> {
  const found = await deps.reviews.findBySecret(secret);
  if (found === null || found.requesterDisabled) return { kind: 'unauthorized' };
  const { review, body } = found;
  if (review.id !== reviewId || !(await readsDraft(deps, requesterOf(review), review.noteId))) {
    return { kind: 'not_found' };
  }
  return { kind: 'granted', grant: { review, body } };
}

/** 頼んだ人。管理者でも、管理者の権限は使わない */
const requesterOf = ({ requesterId }: Review): SessionViewer => ({
  kind: 'session',
  userId: requesterId,
  role: 'member',
});

/** AI に渡すもの。ノートの ID・題・範囲の前後の文は渡さない */
export type Manuscript = Pick<Review, 'agent' | 'focus' | 'instruction'> & { text: string };

/** 頼んだ範囲の原稿（GET /reviews/{reviewId}/manuscript）。終わったか、期限の切れた依頼なら closed */
export function readManuscript(
  deps: Pick<ReviewDeps, 'clock'>,
  { review, body }: ReviewGrant,
): { kind: 'read'; manuscript: Manuscript } | { kind: 'closed' } {
  if (body === null || reviewStateAt(review, deps.clock.now()).kind !== 'running') {
    return { kind: 'closed' };
  }
  const { agent, focus, instruction, scope } = review;
  return {
    kind: 'read',
    manuscript: { agent, focus, instruction, text: manuscriptOf(body, scope) },
  };
}

/** AI の指摘 1 件 */
export interface ReviewItem
  extends Pick<RemarkSuggestion, 'original' | 'replacement'>,
    Pick<Suggestion, 'category' | 'priority' | 'evidence'> {
  reason: string;
}

export type ReviewResult =
  { kind: 'reviewed'; items: ReviewItem[] } | { kind: 'failed'; failure: ReviewFailure };

export type FinishReviewResult =
  { kind: 'finished'; review: CurrentReview } | { kind: 'closed' } | { kind: 'not_found' };

/**
 * 結果を受け取って依頼を終え、指摘を修正提案にする（POST /reviews/{reviewId}/result）。下書きは変えない。
 * もう結果の届いた依頼への送り直しは、変えずに先の結果を返す。取り消したか期限の切れた依頼なら closed で、何も足さない。
 * 指摘の分け方は、行をロックする前に決める（変換に長くかかることがある）。頼んだときの本文の写しだけを見るので、待つ間に下書きが進んでも変わらない
 */
export async function finishReview(
  deps: ReviewDeps,
  grant: ReviewGrant,
  result: ReviewResult,
): Promise<FinishReviewResult> {
  const { review: seen } = grant;
  // 期限は届いた時刻で決める。指摘を分けるのに長くかかっても、届いた結果を捨てない
  const arrivedAt = deps.clock.now();
  const answered = answerOf(seen, arrivedAt);
  if (answered !== null) return answered;
  const viewer = requesterOf(seen);
  const items = result.kind === 'reviewed' ? result.items : [];
  const placed = await place(deps, grant, items);
  const count = await openCounter(deps, viewer, seen.noteId);
  const finished = await deps.reviews.finish<FinishReviewResult>(
    seen,
    placed.map(({ content }) => content),
    ({ note, review, same, open }): ReviewFinish | FinishReviewResult => {
      if (note === null || review === null || !canReadDraft(note, viewer)) {
        return { kind: 'not_found' };
      }
      const settled = answerOf(review, arrivedAt);
      if (settled !== null) return settled;
      const at = deps.clock.now();
      if (result.kind === 'failed') {
        return { state: { kind: 'failed', at, failure: result.failure }, suggestions: [] };
      }
      const { userId } = viewer;
      const { agent, baseVersion } = review;
      const sender = { kind: 'review', userId, agent, baseVersion } as const;
      const room = OPEN_SUGGESTIONS_MAX - count(fromAi(open));
      const added = new Map<string, ReviewFinish['suggestions'][number]>();
      /** 前のレビューでも出ていて、まだ決めていない案 */
      const waiting = new Set<string>();
      placed.forEach(({ content, item: { reason, category, priority, evidence } }, i) => {
        // 何も指さない指摘は、中身だけでは見分けられない
        const mine = same[i]?.find(
          ({ origin, reason: other }) =>
            isSameSender(origin, sender) && (content.kind !== 'remark' || other === reason),
        );
        if (mine?.status === 'open') waiting.add(mine.id);
        const key = JSON.stringify(content.kind === 'remark' ? [content, reason] : content);
        if (mine !== undefined || added.has(key) || added.size >= room) return;
        const about = { reason, category, priority, evidence };
        added.set(key, { ...about, content, sender, id: deps.ids.newId(), createdAt: at });
      });
      const suggested = added.size + waiting.size;
      const refused = result.items.length - suggested;
      return { state: { kind: 'done', at, suggested, refused }, suggestions: [...added.values()] };
    },
  );
  if ('kind' in finished) return finished;
  return { kind: 'finished', review: finished };
}

/** もう終わった依頼なら、結果の送り直しへの答え。まだ受け取れるなら null */
function answerOf(review: Review, now: Date): FinishReviewResult | null {
  const state = reviewStateAt(review, now);
  switch (state.kind) {
    case 'running':
      return null;
    case 'done':
    case 'failed':
      return { kind: 'finished', review };
    case 'canceled':
    case 'expired':
      return { kind: 'closed' };
  }
}

/** 指摘を、預けられる案の中身にする。頼んだ範囲にない文への指摘など、書き手に見せないものは除く */
async function place(
  deps: Pick<ReviewDeps, 'markdown'>,
  { review, body }: ReviewGrant,
  items: readonly ReviewItem[],
): Promise<{ item: ReviewItem; content: SuggestionContent }[]> {
  if (body === null || items.length === 0) return [];
  const viewer = requesterOf(review);
  const parsed = await parse(deps, viewer, body);
  const manuscript = manuscriptOf(body, review.scope);
  const range = scopeIn(body, review.scope);
  const placed: { item: ReviewItem; content: SuggestionContent }[] = [];
  // 1 件ずつ変換する。まとめて頼むと、同じ人の公開やプレビューの変換が、全部の後ろで待つ
  for (const item of items) {
    const remark = remarkOf(manuscript, item);
    if (remark === null) continue;
    const content = parsed && (await textOf(deps, viewer, parsed, range, remark));
    placed.push({ item, content: content ?? remark });
  }
  return placed;
}

/**
 * 読むだけの指摘としての形。指している文が原稿にないもの（AI の思い違いや、頼んだ範囲の外の文）と、
 * 入れる文に文字の向きを変える文字があるものは null
 */
function remarkOf(
  manuscript: string,
  { original, replacement }: ReviewItem,
): RemarkSuggestion | null {
  // 空白だけの文は、どこを指しているか分からない
  const quote = original?.trim() ? withLf(original) : null;
  const rewritten = replacement === null ? null : withLf(replacement);
  if (quote !== null && !manuscript.includes(quote)) return null;
  if (rewritten !== null && hasDirectionMarks(rewritten)) return null;
  // 指している文と同じ文や、指す文のない空の文は、書き直した文にならない
  const proposes = rewritten !== quote && !(quote === null && rewritten === '');
  return { kind: 'remark', original: quote, replacement: proposes ? rewritten : null };
}

/**
 * 指摘のうち、いまの修正提案（createSuggestion）と同じ決まりで 1 か所を替えられるもの。原稿の中に同じ文が 2 つあれば、どちらのことか推測しない
 */
async function textOf(
  deps: Pick<ReviewDeps, 'markdown'>,
  viewer: SessionViewer,
  parsed: ParsedBody,
  { start, end }: BodyRange,
  { original, replacement }: RemarkSuggestion,
): Promise<TextSuggestion | null> {
  if (original === null || replacement === null) return null;
  if (!isSuggestedText(original) || !isSuggestedText(replacement)) return null;
  const inside = parsed.body.slice(start, end);
  if (inside.includes(original, inside.indexOf(original) + 1)) return null;
  const found = targetOf(parsed, { start, end }, original);
  if (typeof found === 'string') return null;
  const content: TextSuggestion = { kind: 'text', target: found.target, original, replacement };
  const next = await replaced(deps, viewer, parsed, found.at, content);
  return next.kind === 'replaced' ? content : null;
}
