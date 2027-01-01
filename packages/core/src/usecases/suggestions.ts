import { growsTooLarge } from '../domain/draft-edit.js';
import {
  canReadDraft,
  type NoteDraft,
  type SessionViewer,
  sectionRange,
  type TokenViewer,
  type Viewer,
} from '../domain/note.js';
import {
  CLOSED_SUGGESTIONS_LISTED,
  type LocateRefusal,
  locate,
  OPEN_SUGGESTIONS_MAX,
  type ParsedBody,
  type PlaceRefusal,
  replacesTextOnly,
  type Suggestion,
  sameSuggestion,
  type TextSuggestion,
  targetOf,
  withReplacement,
} from '../domain/suggestion.js';
import type { MarkdownRenderer, SuggestionClosing, SuggestionRepository } from '../ports/index.js';
import { getDraft, headingsOf, type NoteDeps, type UpdateNoteResult, writeDraft } from './notes.js';

/**
 * 下書きへの修正提案。出すのはトークン（書き手の外部の AI）、下書きに入れるか見送るかを決めるのは画面のログインだけ。
 * 案も、件数も、下書きを読める人にだけ見せる
 */

interface SuggestionDeps extends Pick<NoteDeps, 'notes' | 'ids' | 'clock'> {
  suggestions: SuggestionRepository;
  markdown: MarkdownRenderer;
}

/** 入れる文が、文字のまま画面に出ないか、ほかの所の見え方を変える */
type ReplacementRefusal = 'replacement_not_plain' | 'too_complex';

/** 出した側が書く修正提案 */
export interface NewSuggestionInput
  extends Pick<TextSuggestion, 'original' | 'replacement'>,
    Pick<Suggestion, 'reason' | 'category' | 'priority' | 'evidence'> {
  /** original を探す節の見出しのアンカー。省けば本文全体から探す */
  heading?: string | undefined;
}

export type CreateSuggestionResult =
  | { kind: 'saved'; suggestion: Suggestion }
  | { kind: 'not_found' }
  | { kind: 'conflict'; current: NoteDraft }
  | { kind: 'heading_not_found' | 'too_many' | PlaceRefusal | ReplacementRefusal };

/**
 * 修正提案を 1 件預かる（POST /notes/{id}/edit-suggestions）。下書きは変えず、バージョン番号も進めない。
 * 同じトークンの同じ案が、取り下げのほかの形で残っていれば、新しく作らずにそれを返す（送り直しと、見送った案をまた出すことを、書き手に 2 回見せない）。
 * 段落の読み取りは、行をロックする前に済ませる（変換に長くかかることがある）。ロックした行のバージョン番号が同じなら、本文も段落も同じ
 */
export async function createSuggestion(
  deps: SuggestionDeps,
  viewer: TokenViewer,
  noteId: string,
  expectedVersion: number,
  { heading, original, replacement, ...about }: NewSuggestionInput,
): Promise<CreateSuggestionResult> {
  const draft = await getDraft(deps, viewer, noteId);
  if (draft === null) return { kind: 'not_found' };
  if (draft.version !== expectedVersion) return { kind: 'conflict', current: draft };

  const headings = heading === undefined ? [] : await headingsOf(deps, viewer, draft.body);
  const parsed = await parse(deps, viewer, draft.body);
  if (headings === null || parsed === null) return { kind: 'too_complex' };
  const section =
    heading === undefined
      ? { start: 0, end: draft.body.length }
      : sectionRange({ body: draft.body, headings }, heading);
  if (section === null) return { kind: 'heading_not_found' };
  const place = targetOf(parsed, section, original);
  if (typeof place === 'string') return { kind: place };
  const content: TextSuggestion = { kind: 'text', target: place.target, original, replacement };
  const next = await replaced(deps, viewer, parsed, place.at, content);
  if (next.kind !== 'replaced') return next;

  type Decision =
    { kind: 'saved'; suggestion: Suggestion } | { kind: 'not_found' | 'conflict' | 'too_many' };
  const saved = await deps.suggestions.create<Decision>(noteId, content, (note, others) => {
    if (note === null || !canReadDraft(note, viewer)) return { kind: 'not_found' };
    if (note.version !== expectedVersion) return { kind: 'conflict' };
    const same = others.find(
      (other) =>
        other.origin.tokenId === viewer.tokenId &&
        other.status !== 'withdrawn' &&
        sameSuggestion(other.content, content),
    );
    if (same !== undefined) return { kind: 'saved', suggestion: same };
    if (others.filter(({ status }) => status === 'open').length >= OPEN_SUGGESTIONS_MAX) {
      return { kind: 'too_many' };
    }
    return {
      ...about,
      id: deps.ids.newId(),
      tokenId: viewer.tokenId,
      baseVersion: expectedVersion,
      createdAt: deps.clock.now(),
    };
  });
  if (!('kind' in saved)) return { kind: 'saved', suggestion: saved };
  if (saved.kind === 'saved') return saved;
  if (saved.kind !== 'conflict') return { kind: saved.kind };
  const current = await getDraft(deps, viewer, noteId);
  return current === null ? { kind: 'not_found' } : { kind: 'conflict', current };
}

async function parse(
  { markdown }: Pick<SuggestionDeps, 'markdown'>,
  { userId }: Viewer,
  body: string,
): Promise<ParsedBody | null> {
  const blocks = await markdown.textBlocks(body, userId);
  return blocks && { body, blocks };
}

/** at にある文だけを替えた本文。文字だけの置き換えにならなければ、理由を返す */
async function replaced(
  deps: Pick<SuggestionDeps, 'markdown'>,
  viewer: Viewer,
  before: ParsedBody,
  at: number,
  content: TextSuggestion,
): Promise<{ kind: 'replaced'; body: string } | { kind: ReplacementRefusal }> {
  const after = await parse(deps, viewer, withReplacement(before.body, at, content));
  if (after === null) return { kind: 'too_complex' };
  return replacesTextOnly(before, after, at, content)
    ? { kind: 'replaced', body: after.body }
    : { kind: 'replacement_not_plain' };
}

/** 案と、いまの下書きと照らした状態 */
export interface ListedSuggestion {
  suggestion: Suggestion;
  /** ready は、指す所がいまの下書きに 1 つだけある。needs_review は、変わったかどれか分からない。閉じた案は null */
  state: 'ready' | 'needs_review' | null;
}

/**
 * ノートの修正提案（GET /notes/{id}/edit-suggestions）と、照らした下書きのバージョン番号。開いている案は出した順にすべて、withClosed なら続けて閉じた案を新しい順に。
 * 下書きを読める人に、画面のログインならすべてを、トークンならそのトークンが出したものだけを返す（ほかの人の AI の案を渡さない）。読めなければ null
 */
export async function listSuggestions(
  deps: Omit<SuggestionDeps, 'ids' | 'clock'>,
  viewer: Viewer,
  noteId: string,
  { withClosed }: { withClosed: boolean },
): Promise<{ version: number; suggestions: ListedSuggestion[] } | null> {
  const draft = await getDraft(deps, viewer, noteId);
  if (draft === null) return null;
  const tokenId = viewer.kind === 'token' ? viewer.tokenId : null;
  const open = await deps.suggestions.listOpen(noteId, tokenId);
  const closed = withClosed
    ? await deps.suggestions.listClosed(noteId, tokenId, CLOSED_SUGGESTIONS_LISTED)
    : [];
  const parsed = open.length === 0 ? null : await parse(deps, viewer, draft.body);
  const stateOf = ({ content }: Suggestion) =>
    parsed !== null && typeof locate(parsed, content) === 'number' ? 'ready' : 'needs_review';
  return {
    version: draft.version,
    suggestions: [
      ...open.map((suggestion) => ({ suggestion, state: stateOf(suggestion) }) as const),
      ...closed.map((suggestion) => ({ suggestion, state: null })),
    ],
  };
}

/** 案がもう別の形で閉じていて、変えられない */
interface AlreadyClosed {
  kind: 'already_closed';
  suggestion: Suggestion;
}

export type ApplySuggestionResult =
  | { kind: 'applied'; suggestion: Suggestion; draft: NoteDraft }
  | Exclude<UpdateNoteResult, { kind: 'updated' | 'forbidden' }>
  | AlreadyClosed
  | ApplyRefusal;

interface ApplyRefusal {
  kind: LocateRefusal | ReplacementRefusal | 'body_too_large';
}

/**
 * 修正提案を下書きに入れる（POST /notes/{id}/edit-suggestions/{sid}/apply）。替えるのは案の指す 1 か所だけで、公開はしない。
 * 版と編集のセッションの扱いは、書き手の自動保存と同じ。もう入れた案の送り直しは、書き直さずに成功にする。
 * 指す所がいまの下書きで決まらなければ、何も書かずに理由を返す
 */
export async function applySuggestion(
  deps: SuggestionDeps,
  viewer: SessionViewer,
  noteId: string,
  id: string,
  expectedVersion: number,
): Promise<ApplySuggestionResult> {
  const seen = await openSuggestion(deps, viewer, noteId, id);
  if (seen.kind !== 'open') return seen;
  const { suggestion, draft } = seen;

  // 書き換える所は、行をロックする前に決める。ロックした行のバージョン番号が同じなら、本文も同じ
  const next =
    draft.version === expectedVersion
      ? await applied(deps, viewer, draft.body, suggestion.content)
      : null;
  const result = await writeDraft<ApplyRefusal>(deps, viewer, noteId, expectedVersion, (body) => {
    // 読んだあとに版が進んだ
    if (next === null) return 'conflict';
    if (next.kind !== 'replaced') return next;
    if (growsTooLarge(body, next.body)) return { kind: 'body_too_large' };
    return { body: next.body, applies: id };
  });
  if (result.kind === 'updated') {
    const { draft: written } = result;
    return {
      kind: 'applied',
      suggestion: {
        ...suggestion,
        status: 'applied',
        closedBy: viewer.userId,
        closedAt: written.updatedAt,
        appliedVersion: written.version,
      },
      draft: written,
    };
  }
  // 待つ間に閉じられたなら、書けなかったわけは下書きの食い違いではない。同じ操作が重なっただけなら成功にする
  const now = await openSuggestion(deps, viewer, noteId, id);
  if (now.kind !== 'open') return now;
  return result.kind === 'forbidden' ? { kind: 'not_found' } : result;
}

/** 案の指す 1 か所だけを替えた、いまの本文 */
async function applied(
  deps: Pick<SuggestionDeps, 'markdown'>,
  viewer: Viewer,
  body: string,
  content: TextSuggestion,
): Promise<{ kind: 'replaced'; body: string } | ApplyRefusal> {
  const parsed = await parse(deps, viewer, body);
  if (parsed === null) return { kind: 'too_complex' };
  const at = locate(parsed, content);
  return typeof at === 'string' ? { kind: at } : replaced(deps, viewer, parsed, at, content);
}

/** 開いている案と下書き。もう閉じた案なら、反映の答え */
async function openSuggestion(
  deps: Pick<SuggestionDeps, 'notes' | 'suggestions'>,
  viewer: SessionViewer,
  noteId: string,
  id: string,
): Promise<
  | { kind: 'open'; suggestion: Suggestion; draft: NoteDraft }
  | { kind: 'applied'; suggestion: Suggestion; draft: NoteDraft }
  | { kind: 'not_found' }
  | AlreadyClosed
> {
  const draft = await getDraft(deps, viewer, noteId);
  if (draft === null) return { kind: 'not_found' };
  const suggestion = await deps.suggestions.find(noteId, id);
  if (suggestion === null) return { kind: 'not_found' };
  const { status } = suggestion;
  if (status === 'open' || status === 'applied') return { kind: status, suggestion, draft };
  return { kind: 'already_closed', suggestion };
}

export type CloseSuggestionResult =
  { kind: 'closed'; suggestion: Suggestion } | { kind: 'not_found' } | AlreadyClosed;

/**
 * 修正提案を、下書きに入れずに閉じる（POST /notes/{id}/edit-suggestions/{sid}/close）。declined は見送った、handled は別の形で直した。
 * 下書きは変えないので、ほかの人が編集していても閉じられる
 */
export const closeSuggestion = (
  deps: Pick<SuggestionDeps, 'suggestions' | 'clock'>,
  viewer: SessionViewer,
  noteId: string,
  id: string,
  outcome: 'declined' | 'handled',
): Promise<CloseSuggestionResult> => close(deps, viewer, noteId, id, outcome);

/**
 * 自分のトークンが出した修正提案を取り下げる（POST /notes/{id}/edit-suggestions/{sid}/withdraw）。
 * 同じ人のものでも、ほかのトークンが出した案は、ないときと同じ not_found
 */
export const withdrawSuggestion = (
  deps: Pick<SuggestionDeps, 'suggestions' | 'clock'>,
  viewer: TokenViewer,
  noteId: string,
  id: string,
): Promise<CloseSuggestionResult> => close(deps, viewer, noteId, id, 'withdrawn');

/** 画面のログインならどの案も、トークンなら自分が出した案だけを閉じられる */
const mayClose = (viewer: Viewer, { origin }: Suggestion) =>
  viewer.kind === 'session' || origin.tokenId === viewer.tokenId;

/** 案を outcome で閉じる。もう同じ形で閉じていれば、変えずに成功にする（応答だけが届かなかった送り直し） */
async function close(
  deps: Pick<SuggestionDeps, 'suggestions' | 'clock'>,
  viewer: Viewer,
  noteId: string,
  id: string,
  outcome: SuggestionClosing['outcome'],
): Promise<CloseSuggestionResult> {
  const closed = await deps.suggestions.close<CloseSuggestionResult>(
    noteId,
    id,
    (note, suggestion) => {
      if (note === null || !canReadDraft(note, viewer)) return { kind: 'not_found' };
      if (suggestion === null || !mayClose(viewer, suggestion)) return { kind: 'not_found' };
      const { status } = suggestion;
      if (status === 'open') return { outcome, by: viewer.userId, at: deps.clock.now() };
      return { kind: status === outcome ? 'closed' : 'already_closed', suggestion };
    },
  );
  return 'kind' in closed ? closed : { kind: 'closed', suggestion: closed };
}
