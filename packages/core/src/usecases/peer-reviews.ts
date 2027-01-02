import { attachmentIdsIn } from '../domain/attachment.js';
import {
  canManage,
  canReadDraft,
  type NoteDraft,
  type SessionViewer,
  type Viewer,
} from '../domain/note.js';
import {
  CONFIRMED_PEER_REVIEWS_LISTED,
  canceled,
  canReadPeerReview,
  confirmed,
  isRequestedByOwner,
  PEER_REVIEWS_MAX,
  type PeerReview,
  type ReviewManuscript,
} from '../domain/peer-review.js';
import { withLf } from '../domain/review.js';
import { type DiffLine, lineDiff } from '../domain/revision.js';
import {
  CLOSED_SUGGESTIONS_LISTED,
  isOnScreen,
  OPEN_SUGGESTIONS_MAX,
  type ReadText,
  type RemarkSuggestion,
  type Suggestion,
  type SuggestionContent,
  sideOf,
  targetOfRead,
} from '../domain/suggestion.js';
import type {
  MarkdownRenderer,
  NewPeerReviews,
  NewSuggestion,
  PeerReviewInNote,
  PeerReviewRepository,
  ReceivedPeerReview,
  SuggestionRepository,
} from '../ports/index.js';
import { draftResolvers, getDraft, type NoteDeps, shownFiles } from './notes.js';
import { alreadySent, parse, remarkOf, textAt, textOf } from './suggestion-drafting.js';

/**
 * 書き手が選んだ人に頼む、原稿の確認。頼む・取り消すのは持ち主の、確認済みにするのは頼まれた人の画面のログインだけで、
 * AI（トークン）は、頼まれた人として原稿を読み、案を返すことだけができる。
 * 頼まれた人に見せるのは、頼んだときの原稿と、本人が返した案だけ。いまの下書きのことは、進んだかどうかも見せない。
 * 読めない依頼への答えは、どの操作でも、ない依頼と同じにする
 */

interface PeerReviewDeps extends Pick<NoteDeps, 'notes' | 'ids' | 'clock'> {
  peerReviews: PeerReviewRepository;
  suggestions: Pick<SuggestionRepository, 'listOpen' | 'listClosed' | 'countOpenByPeerReview'>;
  markdown: MarkdownRenderer;
}

/* ---------- 書き手の側 ---------- */

export type RequestPeerReviewsResult =
  /** reviews は、頼んだ人の順に 1 人 1 つ。もう頼んであった人のものは、もとの依頼 */
  | { kind: 'requested'; reviews: PeerReview[] }
  | { kind: 'not_found' | 'forbidden' }
  /** handles は、いないか、無効か、承認待ちか、持ち主自身で、頼めない人 */
  | { kind: 'user_not_found'; handles: string[] }
  | { kind: 'conflict'; current: NoteDraft }
  /** 本文を変換しきれない。公開もできない */
  | { kind: 'too_complex' }
  | { kind: 'too_many' };

/**
 * 見ている下書き（expectedVersion）の原稿の確認を頼む（POST /notes/{id}/peer-reviews）。下書きは変えず、公開も止めない。
 * 同じ版をもう頼んである人には、新しく作らずにもとの依頼を返す。全員がそうなら、下書きが進んでいても成功にする（応答だけが届かなかった送り直し）。
 * 頼めない人が 1 人でもいれば、だれにも頼まない（一部だけに頼むと、確かめた相手と違ってしまう）。
 * 見せる相手を選ぶ明示の操作なので、共同編集者を足すとき（addCoEditor）と同じく、秘密情報では止めない
 */
export async function requestPeerReviews(
  deps: PeerReviewDeps & Pick<NoteDeps, 'users' | 'attachments'>,
  viewer: SessionViewer,
  noteId: string,
  expectedVersion: number,
  { reviewers, message }: { reviewers: string[]; message: string | null },
): Promise<RequestPeerReviewsResult> {
  const draft = await getDraft(deps, viewer, noteId);
  if (draft === null) return { kind: 'not_found' };
  if (!canManage(draft, viewer)) return { kind: 'forbidden' };
  const people = new Map(
    (await deps.users.findActiveByHandles(reviewers)).map(({ handle, userId }) => [handle, userId]),
  );
  const unable = [...new Set(reviewers)].filter(
    (handle) => (people.get(handle) ?? viewer.userId) === viewer.userId,
  );
  if (unable.length > 0) return { kind: 'user_not_found', handles: unable };
  const asked = [...new Set(reviewers)].flatMap((handle) => people.get(handle) ?? []);
  // 変換には長くかかることがあるので、行をロックする前に済ませる。ロックした行のバージョン番号が同じなら、題も本文も同じ
  const manuscript = draft.version === expectedVersion ? await frozen(deps, viewer, draft) : null;

  const requests = new Map<string, PeerReview>();
  type Refusal = {
    kind: 'known' | 'not_found' | 'forbidden' | 'conflict' | 'too_complex' | 'too_many';
  };
  const decided = await deps.peerReviews.create<Refusal>(
    noteId,
    (note, active): NewPeerReviews | Refusal => {
      if (note === null || !canReadDraft(note, viewer)) return { kind: 'not_found' };
      if (!canManage(note, viewer)) return { kind: 'forbidden' };
      const mine = active.filter((review) => isRequestedByOwner(note, review));
      for (const review of mine) {
        if (review.version === expectedVersion) requests.set(review.reviewer.id, review);
      }
      const added = asked.filter((userId) => !requests.has(userId));
      if (added.length === 0) return { kind: 'known' };
      if (note.version !== expectedVersion || draft.version !== expectedVersion) {
        return { kind: 'conflict' };
      }
      if (manuscript === null) return { kind: 'too_complex' };
      if (mine.length + added.length > PEER_REVIEWS_MAX) return { kind: 'too_many' };
      return {
        manuscript,
        ownerId: viewer.userId,
        message,
        createdAt: deps.clock.now(),
        reviewers: added.map((userId) => ({ id: deps.ids.newId(), userId })),
      };
    },
  );
  if ('added' in decided) {
    for (const review of decided.added) requests.set(review.reviewer.id, review);
  } else if (decided.kind === 'conflict') {
    const current = await getDraft(deps, viewer, noteId);
    return current === null ? { kind: 'not_found' } : { kind: 'conflict', current };
  } else if (decided.kind !== 'known') {
    return { kind: decided.kind };
  }
  return {
    kind: 'requested',
    reviews: asked.flatMap((userId) => requests.get(userId) ?? []),
  };
}

/** いまの下書きの写し。公開するときと同じ変換をした HTML と、見せてよいファイルを添える。変換しきれなければ null */
async function frozen(
  deps: PeerReviewDeps & Pick<NoteDeps, 'users' | 'attachments'>,
  viewer: SessionViewer,
  draft: NoteDraft,
): Promise<NewPeerReviews['manuscript'] | null> {
  const { title, body, version } = draft;
  const [rendered, files] = await Promise.all([
    deps.markdown.render(body, draftResolvers(deps, viewer, draft)),
    shownFiles(deps, draft, attachmentIdsIn(body)),
  ]);
  if (rendered === null) return null;
  return {
    id: deps.ids.newId(),
    ...{ version, title, body },
    html: rendered.html,
    attachmentIds: files.map(({ attachmentId }) => attachmentId),
  };
}

/** 書き手の一覧で返す依頼の数。取り消していないもの（PEER_REVIEWS_MAX まで）のあとに、取り消したものを新しい順に足す */
const PEER_REVIEWS_LISTED = PEER_REVIEWS_MAX + 100;

/** 書き手に見せる依頼 */
export interface ListedPeerReview {
  review: PeerReview;
  /** 頼んだあとで、下書きの題か本文が変わった */
  changed: boolean;
  /** この依頼で返ってきて、まだ決めていない案の数 */
  openSuggestions: number;
}

/** ノートで頼んだ確認の一覧（GET /notes/{id}/peer-reviews）。下書きを読めなければ null */
export async function listPeerReviews(
  deps: Pick<PeerReviewDeps, 'notes' | 'peerReviews' | 'suggestions'>,
  viewer: Viewer,
  noteId: string,
): Promise<ListedPeerReview[] | null> {
  const note = await deps.notes.findDraftHead(noteId);
  if (note === null || !canReadDraft(note, viewer)) return null;
  const [listed, open] = await Promise.all([
    deps.peerReviews.listForNote(noteId, note.ownerId, PEER_REVIEWS_LISTED),
    deps.suggestions.countOpenByPeerReview(noteId),
  ]);
  return listed.map((each) => ({ ...each, openSuggestions: open.get(each.review.id) ?? 0 }));
}

/** 2 つの原稿の、行ごとの差分 */
export interface ManuscriptDiff {
  from: Pick<ReviewManuscript, 'version' | 'title'>;
  to: Pick<ReviewManuscript, 'version' | 'title'>;
  lines: DiffLine[];
}

type Text = Pick<ReviewManuscript, 'version' | 'title' | 'body'>;
const diffOf = (from: Text, to: Text): ManuscriptDiff => ({
  from: { version: from.version, title: from.title },
  to: { version: to.version, title: to.title },
  lines: lineDiff(from.body, to.body),
});

/** 頼んだ原稿から、いまの下書きへの差分（GET /notes/{id}/peer-reviews/{reviewId}/diff）。取り消した依頼でも見られる。下書きを読めないか、その依頼がなければ null */
export async function diffWithDraft(
  deps: Pick<PeerReviewDeps, 'notes' | 'peerReviews'>,
  viewer: Viewer,
  noteId: string,
  id: string,
): Promise<ManuscriptDiff | null> {
  const draft = await getDraft(deps, viewer, noteId);
  if (draft === null) return null;
  const review = (await deps.peerReviews.find(id))?.review;
  if (review?.noteId !== draft.id || !isRequestedByOwner(draft, review)) return null;
  return diffOf(await manuscriptOf(deps, review), draft);
}

export type CancelPeerReviewResult =
  { kind: 'canceled'; review: PeerReview } | { kind: 'not_found' | 'forbidden' };

/**
 * 頼むのを取り消し、原稿を見せるのをやめる（POST /notes/{id}/peer-reviews/{reviewId}/cancel）。確認済みのものもやめられる。
 * 返ってきた案は書き手のものなので残す。もう取り消した依頼なら、変えずに成功にする
 */
export async function cancelPeerReview(
  deps: Pick<PeerReviewDeps, 'peerReviews' | 'clock'>,
  viewer: SessionViewer,
  noteId: string,
  id: string,
): Promise<CancelPeerReviewResult> {
  const decided = await deps.peerReviews.settle<CancelPeerReviewResult>(
    noteId,
    id,
    (note, review) => {
      if (note === null || !canReadDraft(note, viewer)) return { kind: 'not_found' };
      if (!canManage(note, viewer)) return { kind: 'forbidden' };
      if (review === null || !isRequestedByOwner(note, review)) return { kind: 'not_found' };
      const state = canceled(review.state, deps.clock.now());
      return state === review.state ? { kind: 'canceled', review } : { state };
    },
  );
  return 'kind' in decided ? decided : { kind: 'canceled', review: decided };
}

/* ---------- 頼まれた人の側 ---------- */

/** 頼まれた人が読める依頼。読めないか、なければ null */
async function findReadable(
  { peerReviews }: Pick<PeerReviewDeps, 'peerReviews'>,
  viewer: Viewer,
  id: string,
): Promise<PeerReview | null> {
  const found = await peerReviews.find(id);
  return found !== null && isReadable(viewer)(found) ? found.review : null;
}

const isReadable =
  (viewer: Viewer) =>
  ({ note, review }: PeerReviewInNote): boolean =>
    canReadPeerReview(note, review, viewer);

/** 依頼の原稿。依頼のあるうちは消さない */
async function manuscriptOf(
  { peerReviews }: Pick<PeerReviewDeps, 'peerReviews'>,
  { id, manuscriptId }: PeerReview,
): Promise<ReviewManuscript> {
  const manuscript = await peerReviews.findManuscript(manuscriptId);
  if (manuscript === null) throw new Error(`確認の依頼 ${id} の原稿がない`);
  return manuscript;
}

/** 自分が頼まれた確認の一覧（GET /peer-reviews）。確認を待っているものをすべて、続けて確認済みのものを、それぞれ頼まれた日時の新しい順に。読めなくなったものは入れない */
export async function listReceivedPeerReviews(
  { peerReviews }: Pick<PeerReviewDeps, 'peerReviews'>,
  viewer: Viewer,
): Promise<ReceivedPeerReview[]> {
  const received = await peerReviews.listReceived(viewer.userId, CONFIRMED_PEER_REVIEWS_LISTED);
  return received.filter(isReadable(viewer));
}

/** 頼まれた人に見せる原稿 */
export interface ReadPeerReview {
  review: PeerReview;
  manuscript: ReviewManuscript;
  /** 同じノートで頼まれて、いま読めるほかの依頼。前に読んだ原稿との差分（diffManuscripts）の相手を選ぶのに使う */
  others: ReceivedPeerReview[];
  /** この依頼で自分が返した案。開いているものは返した順にすべて、続けて閉じたものを新しい順に */
  suggestions: Suggestion[];
}

/** 頼まれた原稿を読む（GET /peer-reviews/{reviewId}）。読めなければ null */
export async function readPeerReview(
  deps: Pick<PeerReviewDeps, 'peerReviews' | 'suggestions'>,
  viewer: Viewer,
  id: string,
): Promise<ReadPeerReview | null> {
  const review = await findReadable(deps, viewer, id);
  if (review === null) return null;
  const { noteId } = review;
  const sender = { kind: 'peer', reviewId: review.id } as const;
  const [manuscript, received, open, closed] = await Promise.all([
    manuscriptOf(deps, review),
    deps.peerReviews.listReceivedInNote(viewer.userId, noteId),
    deps.suggestions.listOpen(noteId, sender),
    deps.suggestions.listClosed(noteId, sender, CLOSED_SUGGESTIONS_LISTED),
  ]);
  return {
    review,
    manuscript,
    others: received.filter((each) => each.review.id !== review.id && isReadable(viewer)(each)),
    suggestions: [...open, ...closed],
  };
}

/**
 * 自分が頼まれた原稿どうしの、fromId から id への差分（GET /peer-reviews/{reviewId}/diff）。頼み直されたときに、変わった所だけを読むためのもの。
 * 同じノートの、どちらも読める依頼でなければ null
 */
export async function diffManuscripts(
  deps: Pick<PeerReviewDeps, 'peerReviews'>,
  viewer: Viewer,
  id: string,
  fromId: string,
): Promise<ManuscriptDiff | null> {
  const [to, from] = await Promise.all([
    findReadable(deps, viewer, id),
    findReadable(deps, viewer, fromId),
  ]);
  if (to === null || from?.noteId !== to.noteId) return null;
  const [before, after] = await Promise.all([manuscriptOf(deps, from), manuscriptOf(deps, to)]);
  return diffOf(before, after);
}

export type ConfirmPeerReviewResult =
  { kind: 'confirmed'; review: PeerReview } | { kind: 'not_found' };

/** この原稿を確認済みにする（POST /peer-reviews/{reviewId}/confirm）。もう確認済みなら、初めの日時のまま成功にする。読めなければ not_found */
export async function confirmPeerReview(
  deps: Pick<PeerReviewDeps, 'peerReviews' | 'clock'>,
  viewer: SessionViewer,
  id: string,
): Promise<ConfirmPeerReviewResult> {
  const seen = await findReadable(deps, viewer, id);
  if (seen === null) return { kind: 'not_found' };
  const decided = await deps.peerReviews.settle<ConfirmPeerReviewResult>(
    seen.noteId,
    seen.id,
    (note, review) => {
      if (note === null || review === null || !canReadPeerReview(note, review, viewer)) {
        return { kind: 'not_found' };
      }
      const state = confirmed(review.state, deps.clock.now());
      return state === review.state ? { kind: 'confirmed', review } : { state };
    },
  );
  return 'kind' in decided ? decided : { kind: 'confirmed', review: decided };
}

/** 頼まれた人が返す、コメントか修正提案 */
export interface PeerSuggestionInput extends Pick<RemarkSuggestion, 'original' | 'replacement'> {
  /** 画面で選んだ文の、すぐ前とすぐ後の、画面に出ている文字。null なら、original は原稿の Markdown のままの文 */
  around: Pick<ReadText, 'prefix' | 'suffix'> | null;
  reason: string | null;
}

export type SuggestOnManuscriptResult =
  | { kind: 'saved'; suggestion: Suggestion }
  | { kind: 'not_found' }
  /** original が原稿のどこにもないか、読んだとおりとは違う文になる字が入っている */
  | { kind: 'text_not_found' }
  | { kind: 'too_many' };

/**
 * 原稿へのコメントか修正提案を、書き手に 1 件返す（POST /peer-reviews/{reviewId}/suggestions）。下書きは変えない。
 * 公開の有無・公開範囲・コメントを受け付けるかは問わない（書き手が頼んだので）。確認済みにしたあとでも返せる。
 * コメントまで同じ案が取り下げのほかの形で残っていれば、新しく作らずにそれを返す
 */
export async function suggestOnManuscript(
  deps: Pick<PeerReviewDeps, 'peerReviews' | 'markdown' | 'ids' | 'clock'>,
  viewer: Viewer,
  id: string,
  { reason, ...input }: PeerSuggestionInput,
): Promise<SuggestOnManuscriptResult> {
  const seen = await findReadable(deps, viewer, id);
  if (seen === null) return { kind: 'not_found' };
  const content = await contentOf(deps, viewer, (await manuscriptOf(deps, seen)).body, input);
  if (content === null) return { kind: 'text_not_found' };
  const sender = {
    kind: 'peer',
    reviewId: seen.id,
    baseVersion: seen.version,
    tokenId: viewer.kind === 'token' ? viewer.tokenId : null,
  } as const;
  const suggestion = { reason, category: null, priority: null, evidence: null, sender };
  const saved = await deps.peerReviews.suggest<SuggestOnManuscriptResult>(
    seen.noteId,
    seen.id,
    content,
    ({ note, review, same, open }): NewSuggestion | SuggestOnManuscriptResult => {
      if (note === null || review === null || !canReadPeerReview(note, review, viewer)) {
        return { kind: 'not_found' };
      }
      const sent = alreadySent(same, { content, reason, sender });
      if (sent !== undefined) return { kind: 'saved', suggestion: sent };
      const waiting = open.filter(({ origin }) => sideOf(origin) === sideOf(sender));
      if (waiting.length >= OPEN_SUGGESTIONS_MAX) return { kind: 'too_many' };
      return { ...suggestion, id: deps.ids.newId(), createdAt: deps.clock.now() };
    },
  );
  return 'kind' in saved ? saved : { kind: 'saved', suggestion: saved };
}

/**
 * 案の中身。1 か所の文字だけを替えられるものは修正提案に、ほか（コメント、コードや装飾の中、何か所かにある文など）は読むだけの指摘にする。
 * 断らないのは、手順の記事のコードを直す案を、書き手に届けるため。原稿にない文を指していれば null
 */
async function contentOf(
  deps: Pick<PeerReviewDeps, 'markdown'>,
  viewer: Viewer,
  body: string,
  { original, replacement, around }: Omit<PeerSuggestionInput, 'reason'>,
): Promise<SuggestionContent | null> {
  const remark = remarkOf({ original, replacement });
  if (remark?.original == null) return remark;
  if (around === null && !withLf(body).includes(remark.original)) return null;
  const parsed = await parse(deps, viewer, body);
  // 段落を読み取れなくても、コメントは届ける
  if (parsed === null) return remark;
  if (around === null) {
    return (await textOf(deps, viewer, parsed, { start: 0, end: body.length }, remark)) ?? remark;
  }
  // 画面の文は Markdown と違う（装飾の記号がない）ので、原稿にあるかは、画面に出る文字で確かめる
  if (!isOnScreen(parsed, remark.original)) return null;
  const place = targetOfRead(parsed, { ...around, exact: remark.original });
  return (await textAt(deps, viewer, parsed, place, remark)) ?? remark;
}
