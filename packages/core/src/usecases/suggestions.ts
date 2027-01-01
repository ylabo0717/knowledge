import { growsTooLarge } from '../domain/draft-edit.js';
import {
  canReadDraft,
  isListedFor,
  type NoteDraft,
  type SessionViewer,
  sectionRange,
  type TokenViewer,
  type Viewer,
  type Visibility,
} from '../domain/note.js';
import {
  CLOSED_SUGGESTIONS_LISTED,
  isFromAi,
  isSameSender,
  type LocateRefusal,
  locate,
  OPEN_READER_SUGGESTIONS_MAX,
  OPEN_SUGGESTIONS_MAX,
  type ParsedBody,
  type PlaceRefusal,
  type ReadText,
  replacesTextOnly,
  type Suggestion,
  type SuggestionContent,
  type SuggestionSender,
  type TextSuggestion,
  targetOf,
  targetOfRead,
  withReplacement,
} from '../domain/suggestion.js';
import type {
  MarkdownRenderer,
  NewSuggestion,
  NoteForSuggestion,
  SuggestionClosing,
  SuggestionRepository,
} from '../ports/index.js';
import {
  getDraft,
  getNote,
  headingsOf,
  lockedAccess,
  type NoteDeps,
  type UpdateNoteResult,
  writeDraft,
} from './notes.js';
import {
  atPublished,
  type NewRelation,
  type RelationProblemReason,
  type ReviewedRelation,
  reviewRelations,
  withRelations,
} from './relations.js';

/**
 * 下書きへの提案（本文の修正と、ほかのノートとの関係）。出すのはトークン（書き手の外部の AI）と、本文の修正なら公開中の版を読んだ人、
 * 下書きに入れるか見送るかを決めるのは書き手の画面のログインだけ。案も、件数も、下書きを読める人にだけ見せる。読者には、自分が送ったものと、
 * その結果だけを見せる。関係の案は、相手のノートを読めない人には、ないものとして扱う（相手の根拠の文を持ち、理由にも相手のことを書いてあるため）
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
    Pick<Suggestion, 'category' | 'priority' | 'evidence'> {
  reason: string;
  /** original を探す節の見出しのアンカー。省けば本文全体から探す */
  heading?: string | undefined;
}

export type CreateSuggestionResult =
  RegisterResult | { kind: 'heading_not_found' | PlaceRefusal | ReplacementRefusal };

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

  return register(deps, viewer, noteId, expectedVersion, content, about);
}

/** 提案された関係を預かれない理由。too_many_relations は、もう上限まで関係が付いている */
export type SuggestRelationResult =
  | RegisterResult
  | { kind: 'refused'; reason: RelationProblemReason }
  | { kind: 'too_many_relations' | 'too_complex' };

/**
 * ほかのノートとの関係の案を 1 件預かる（POST /notes/{id}/relation-suggestions）。下書きは変えない。付けられるかは、書き手が付けるとき
 * （changeRelations）と同じ決まりで確かめ、付けられない案は預からない
 */
export async function suggestRelation(
  deps: SuggestionDeps,
  viewer: TokenViewer,
  noteId: string,
  expectedVersion: number,
  relation: NewRelation,
  reason: string,
): Promise<SuggestRelationResult> {
  const draft = await getDraft(deps, viewer, noteId);
  if (draft === null) return { kind: 'not_found' };
  if (draft.version !== expectedVersion) return { kind: 'conflict', current: draft };
  const next = await withRelation(deps, viewer, draft, relation);
  if (next.kind !== 'related') return next;
  const added = next.relations.at(-1);
  if (added === undefined) throw new Error('確かめた関係がない');
  const { id: _, ...checked } = added;
  return register(
    deps,
    viewer,
    noteId,
    expectedVersion,
    { kind: 'relation', relation: checked },
    {
      reason,
      category: null,
      priority: null,
      evidence: null,
    },
  );
}

type RegisterResult =
  | { kind: 'saved'; suggestion: Suggestion }
  | { kind: 'not_found' }
  | { kind: 'conflict'; current: NoteDraft }
  | { kind: 'too_many' };

/** 確かめた案を預ける。案の種類によらず、読める人・バージョン番号・重なり・件数を、行をロックしてから確かめる */
async function register(
  deps: SuggestionDeps,
  viewer: TokenViewer,
  noteId: string,
  expectedVersion: number,
  content: SuggestionContent,
  about: Pick<Suggestion, 'reason' | 'category' | 'priority' | 'evidence'>,
): Promise<RegisterResult> {
  const hidden = await hiddenTargets(deps, viewer, noteId);
  const counts = ({ content }: Suggestion) =>
    content.kind !== 'relation' || !hidden.has(content.relation.target.noteId);
  const sender = { kind: 'token', tokenId: viewer.tokenId, baseVersion: expectedVersion } as const;
  type Refusal = { kind: 'not_found' | 'conflict' | 'too_many' };
  const saved = await save<Refusal>(
    deps,
    noteId,
    content,
    { ...about, sender },
    {
      before: (note) => {
        if (!canReadDraft(note, viewer)) return { kind: 'not_found' };
        return note.version === expectedVersion ? null : { kind: 'conflict' };
      },
      after: (_, open) =>
        open.filter(counts).length >= OPEN_SUGGESTIONS_MAX ? { kind: 'too_many' } : null,
    },
  );
  if (saved.kind === 'saved') return saved;
  if (saved.kind !== 'conflict') return { kind: saved.kind };
  const current = await getDraft(deps, viewer, noteId);
  return current === null ? { kind: 'not_found' } : { kind: 'conflict', current };
}

/**
 * 開いている関係の案の相手のうち、viewer が読めないノート。その案は見えず、取り下げられないので、上限を埋めないようにする。数ではなくノートを返すのは、
 * ノートをロックするまでに案が閉じられても、残っている案だけを数えるため
 */
async function hiddenTargets(
  deps: Pick<SuggestionDeps, 'notes' | 'suggestions'>,
  viewer: Viewer,
  noteId: string,
): Promise<ReadonlySet<string>> {
  const targets = new Set(
    relationsIn(await deps.suggestions.listOpen(noteId, null)).map(({ target }) => target.noteId),
  );
  if (targets.size === 0) return targets;
  for (const { id } of await deps.notes.findSummaries([...targets], viewer.userId)) {
    targets.delete(id);
  }
  return targets;
}

/** 読者が公開中の本文から選んだ文と、替える文 */
export interface NewReaderSuggestionInput extends ReadText {
  /** 選んだときに読んでいた、公開中の版の番号 */
  revision: number;
  replacement: string;
  reason: string | null;
}

export type CreateReaderSuggestionResult =
  | { kind: 'saved'; suggestion: Suggestion }
  | { kind: 'not_found' | 'own_note' | 'closed' | 'too_many' }
  /** 選んだ版が、もう公開中ではない。revision はいまの公開中の版の番号 */
  | { kind: 'revision_changed'; revision: number }
  | { kind: Exclude<PlaceRefusal, 'text_not_found'> | ReplacementRefusal };

/**
 * 公開中の版を読んだ人から、修正提案を 1 件預かる（POST /notes/{id}/reader-suggestions）。下書きも公開中の版も変えない。
 * 送り直しの扱いは createSuggestion と同じ。受け付けているかは、送り直しに先の案を返せるよう、行をロックしてから確かめる
 */
export async function createReaderSuggestion(
  deps: SuggestionDeps,
  viewer: SessionViewer,
  noteId: string,
  { exact, prefix, suffix, revision, replacement, reason }: NewReaderSuggestionInput,
): Promise<CreateReaderSuggestionResult> {
  const note = await getNote(deps, viewer, noteId);
  if (note === null) return { kind: 'not_found' };
  if (note.revision !== revision) return { kind: 'revision_changed', revision: note.revision };

  const parsed = await parse(deps, viewer, note.body);
  if (parsed === null) return { kind: 'too_complex' };
  const place = targetOfRead(parsed, { exact, prefix, suffix });
  if (typeof place === 'string') return { kind: place };
  const { target, at } = place;
  const content: TextSuggestion = { kind: 'text', target, original: exact, replacement };
  const next = await replaced(deps, viewer, parsed, at, content);
  if (next.kind !== 'replaced') return next;

  const sender = { kind: 'reader', userId: viewer.userId, revision } as const;
  const about = { reason, category: null, priority: null, evidence: null, sender };
  return save<CreateReaderSuggestionResult>(deps, noteId, content, about, {
    before: (locked) => {
      const { publishedRevision } = locked;
      if (publishedRevision === null || !isReadBy(locked, viewer)) return { kind: 'not_found' };
      if (locked.ownerId === viewer.userId) return { kind: 'own_note' };
      return publishedRevision === revision
        ? null
        : { kind: 'revision_changed', revision: publishedRevision };
    },
    after: ({ acceptsComments }, open) => {
      if (!acceptsComments) return { kind: 'closed' };
      const mine = open.filter(({ origin }) => isSameSender(origin, sender));
      const full =
        open.length >= OPEN_SUGGESTIONS_MAX || mine.length >= OPEN_READER_SUGGESTIONS_MAX;
      return full ? { kind: 'too_many' } : null;
    },
  });
}

/** 公開中の版を、管理者としてではなく読める人か */
const isReadBy = (note: NoteForSuggestion, { userId }: SessionViewer) =>
  isListedFor(lockedAccess(note), userId);

/**
 * 同じ側の同じ案が、取り下げのほかの形で残っていればそれを返し、なければ足す。
 * before は送り直しでも断る理由、after は新しく足すときだけ断る理由を、ロックした行で確かめる。open は同じ側（書き手の AI か、読者）が出した、
 * 開いている案（読者の案でいっぱいになっても、書き手の AI の案を預かれるように、分けて数える）
 */
async function save<R extends { kind: string }>(
  deps: Pick<SuggestionDeps, 'suggestions' | 'ids' | 'clock'>,
  noteId: string,
  content: SuggestionContent,
  suggestion: Omit<NewSuggestion, 'id' | 'createdAt'>,
  refuse: {
    before: (note: NoteForSuggestion) => R | null;
    after: (note: NoteForSuggestion, open: Suggestion[]) => R | null;
  },
): Promise<{ kind: 'saved'; suggestion: Suggestion } | { kind: 'not_found' } | R> {
  type Decision = { kind: 'saved'; suggestion: Suggestion } | { kind: 'not_found' } | R;
  const { sender } = suggestion;
  const saved = await deps.suggestions.create<Decision>(noteId, content, (note, { same, open }) => {
    if (note === null) return { kind: 'not_found' };
    const denied = refuse.before(note);
    if (denied !== null) return denied;
    const mine = same.find(
      ({ origin, status }) =>
        isSameSender(origin, sender) &&
        status !== 'withdrawn' &&
        // ここまで来た関係は下書きに付いていないので、反映した案は、書き手があとで外したもの。預かったと答えず、新しい案にする
        !(content.kind === 'relation' && status === 'applied'),
    );
    if (mine !== undefined) return { kind: 'saved', suggestion: mine };
    const refused = refuse.after(
      note,
      open.filter(({ origin }) => isFromAi(origin) === isFromAi(sender)),
    );
    if (refused !== null) return refused;
    return { ...suggestion, id: deps.ids.newId(), createdAt: deps.clock.now() };
  });
  return 'kind' in saved ? saved : { kind: 'saved', suggestion: saved };
}

async function parse(
  { markdown }: Pick<SuggestionDeps, 'markdown'>,
  { userId }: Viewer,
  body: string,
): Promise<ParsedBody | null> {
  const text = await markdown.textBlocks(body, userId);
  return text && { body, ...text };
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
  /** ready は、指す所がいまの下書きに 1 つだけある。needs_review は、変わったかどれか分からないか、非公開のノートの読者の案。閉じた案と、下書きに入れない指摘は null */
  state: 'ready' | 'needs_review' | null;
  /** この人が画面から手で送った案。取り下げることだけができる */
  own: boolean;
  /** 本文の修正が ready なら、いまの下書きで直す文が始まる位置。改行を LF にそろえて数える（画面が持つ本文の位置）。ほかは null */
  at: number | null;
  /** 関係の案の、相手のノートと、付けられない理由（閉じた案では null）。本文の修正なら null */
  relation: ReviewedRelation | null;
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
  const sender = listedFrom(viewer);
  const open = await deps.suggestions.listOpen(noteId, sender);
  const closed = withClosed
    ? await deps.suggestions.listClosed(noteId, sender, CLOSED_SUGGESTIONS_LISTED)
    : [];
  const all = [...open, ...closed];
  const needsText = open.some(({ content }) => content.kind === 'text');
  const parsed = needsText ? await parse(deps, viewer, draft.body) : null;
  const reviewed = await reviewRelations(deps, viewer, draft, {
    open: relationsIn(open),
    closed: relationsIn(closed),
  });
  const suggestions: ListedSuggestion[] = [];
  for (const suggestion of all) {
    const { content, status } = suggestion;
    const own = isOwn(viewer, suggestion);
    const stateOf = (ready: boolean) =>
      status !== 'open' ? null : ready ? 'ready' : 'needs_review';
    if (content.kind === 'text') {
      const found =
        parsed !== null && status === 'open' && mayApply(suggestion, draft)
          ? locate(parsed, content)
          : null;
      const at =
        typeof found === 'number' ? draft.body.slice(0, found).replace(/\r\n/g, '\n').length : null;
      suggestions.push({ suggestion, own, state: stateOf(at !== null), at, relation: null });
      continue;
    }
    if (content.kind === 'remark') {
      suggestions.push({ suggestion, own, state: null, at: null, relation: null });
      continue;
    }
    const relation = reviewed.get(content.relation);
    if (!relation) continue;
    suggestions.push({
      suggestion,
      own,
      state: stateOf(relation.problem === null),
      at: null,
      relation,
    });
  }
  return { version: draft.version, suggestions };
}

/** 書き手はすべての案を見られる。トークンは、自分が出した案だけ */
const listedFrom = (viewer: Viewer) => (viewer.kind === 'token' ? senderOf(viewer) : null);

/**
 * listSuggestions に出る、決まっていない本文の案（修正と指摘）の数。読む画面が開くたびに読むので、下書きを変換せずに数える。
 * 下書きを読めることは、呼ぶ側が先に確かめる
 */
export const countOpenTextSuggestions = (
  { suggestions }: Pick<SuggestionDeps, 'suggestions'>,
  viewer: Viewer,
  noteId: string,
) => suggestions.countOpenTexts(noteId, listedFrom(viewer));

const senderOf = (viewer: Viewer): SuggestionSender =>
  viewer.kind === 'token'
    ? { kind: 'token', tokenId: viewer.tokenId }
    : { kind: 'reader', userId: viewer.userId };

/** 自分が手で送った案か。送った人が書き手になっても、自分では決められない。自分の AI（トークンと、編集画面から頼んだレビュー）が出した案は、自分で決められる */
const isOwn = (viewer: Viewer, { origin }: Suggestion) =>
  viewer.kind === 'session' && isSameSender(origin, senderOf(viewer));

/** 非公開にしている間は、公開中の版に届いた読者の案を下書きに入れない */
const mayApply = ({ origin }: Suggestion, { visibility }: { visibility: Visibility }) =>
  isFromAi(origin) || visibility !== 'private';

/**
 * 読者として自分が送った修正提案（GET /notes/{id}/reader-suggestions）。開いている案は出した順にすべて、続けて閉じた案を新しい順に。
 * 下書きと照らした結果は、未公開の内容が分かるので返さない。いまノートを読めなければ null
 */
export async function listReaderSuggestions(
  deps: Pick<SuggestionDeps, 'notes' | 'suggestions'>,
  viewer: SessionViewer,
  noteId: string,
): Promise<Suggestion[] | null> {
  if ((await getNote(deps, viewer, noteId)) === null) return null;
  const sender = senderOf(viewer);
  const open = await deps.suggestions.listOpen(noteId, sender);
  return [
    ...open,
    ...(await deps.suggestions.listClosed(noteId, sender, CLOSED_SUGGESTIONS_LISTED)),
  ];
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
  | OwnSuggestion
  | ApplyRefusal;

/** 自分が手で送った案なので、自分では決められない */
interface OwnSuggestion {
  kind: 'own_suggestion';
}

type ApplyRefusal =
  | {
      kind:
        | LocateRefusal
        | ReplacementRefusal
        | 'body_too_large'
        | 'private_note'
        | 'too_many_relations';
    }
  /** 関係を、いまの下書きと相手には付けられない */
  | { kind: 'refused'; reason: RelationProblemReason };

/**
 * 修正提案を下書きに入れる（POST /notes/{id}/edit-suggestions/{sid}/apply）。替えるのは案の指す 1 か所か、関係 1 つだけで、公開はしない。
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
      ? await applied(deps, viewer, draft, suggestion.content)
      : null;
  const result = await writeDraft<ApplyRefusal>(
    deps,
    viewer,
    noteId,
    expectedVersion,
    (body, visibility) => {
      // 読んだあとに版が進んだ
      if (next === null) return 'conflict';
      if (!mayApply(suggestion, { visibility })) return { kind: 'private_note' };
      if (next.kind === 'related') return { relations: next.relations, applies: id };
      if (next.kind !== 'replaced') return next;
      if (growsTooLarge(body, next.body)) return { kind: 'body_too_large' };
      return { body: next.body, applies: id };
    },
  );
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

/** 案の指す 1 か所だけを替えた、いまの本文か、案の関係を足した、いまの関係 */
async function applied(
  deps: Pick<SuggestionDeps, 'markdown' | 'notes' | 'ids'>,
  viewer: Viewer,
  draft: NoteDraft,
  content: SuggestionContent,
): Promise<
  | { kind: 'replaced'; body: string }
  | { kind: 'related'; relations: NoteDraft['relations'] }
  | ApplyRefusal
> {
  if (content.kind === 'text') {
    const parsed = await parse(deps, viewer, draft.body);
    if (parsed === null) return { kind: 'too_complex' };
    const at = locate(parsed, content);
    return typeof at === 'string' ? { kind: at } : replaced(deps, viewer, parsed, at, content);
  }
  // 指摘には、替える 1 か所がない
  if (content.kind === 'remark') return { kind: 'original_not_plain' };
  // 相手が公開し直されていても、根拠の文が残っていれば付ける
  return withRelation(deps, viewer, draft, atPublished(content.relation));
}

/** 下書きの関係に relation を 1 つだけ足したもの */
async function withRelation(
  deps: Pick<SuggestionDeps, 'markdown' | 'notes' | 'ids'>,
  viewer: Viewer,
  draft: NoteDraft,
  relation: NewRelation,
): Promise<
  | { kind: 'related'; relations: NoteDraft['relations'] }
  | { kind: 'refused'; reason: RelationProblemReason }
  | { kind: 'too_many_relations' | 'too_complex' }
> {
  const next = await withRelations(deps, viewer, draft, { add: [relation], remove: [] });
  if (next.kind === 'ready') return { kind: 'related', relations: next.relations };
  if (next.kind !== 'refused') {
    return { kind: next.kind === 'too_many' ? 'too_many_relations' : 'too_complex' };
  }
  const [problem] = next.problems;
  if (problem === undefined) throw new Error('付けられない理由がない');
  return { kind: 'refused', reason: problem.reason };
}

const relationsIn = (suggestions: readonly Suggestion[]) =>
  suggestions.flatMap(({ content }) => (content.kind === 'relation' ? [content.relation] : []));

/** 案が、viewer に読めない相手との関係でないか */
async function isShown(
  { notes }: Pick<SuggestionDeps, 'notes'>,
  viewer: Viewer,
  { content }: Suggestion,
): Promise<boolean> {
  if (content.kind !== 'relation') return true;
  return (await notes.findSummaries([content.relation.target.noteId], viewer.userId)).length > 0;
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
  | OwnSuggestion
  | AlreadyClosed
> {
  // 案を先に読む。逆に読むと、間に入った反映のあとの案に、反映の前の下書きを付けて返してしまう
  const suggestion = await deps.suggestions.find(noteId, id);
  const draft = await getDraft(deps, viewer, noteId);
  if (suggestion === null || draft === null || !(await isShown(deps, viewer, suggestion))) {
    return { kind: 'not_found' };
  }
  if (isOwn(viewer, suggestion)) return { kind: 'own_suggestion' };
  const { status } = suggestion;
  if (status === 'open' || status === 'applied') return { kind: status, suggestion, draft };
  return { kind: 'already_closed', suggestion };
}

export type CloseSuggestionResult =
  { kind: 'closed'; suggestion: Suggestion } | { kind: 'not_found' } | AlreadyClosed;

/**
 * 修正提案を、下書きに入れずに閉じる（POST /notes/{id}/edit-suggestions/{sid}/close）。declined は見送った、handled は別の形で直した。
 * reply は、見送るときに出した側へ伝える返事。
 * 下書きは変えないので、ほかの人が編集していても閉じられる
 */
export const closeSuggestion = (
  deps: Pick<SuggestionDeps, 'suggestions' | 'notes' | 'clock'>,
  viewer: SessionViewer,
  noteId: string,
  id: string,
  closing: Pick<SuggestionClosing, 'reply'> & { outcome: 'declined' | 'handled' },
): Promise<CloseSuggestionResult | OwnSuggestion> =>
  close<OwnSuggestion>(deps, viewer, noteId, id, closing, (note, suggestion) => {
    if (!canReadDraft(note, viewer)) return { kind: 'not_found' };
    return isOwn(viewer, suggestion) ? { kind: 'own_suggestion' } : null;
  });

/**
 * 自分のトークンが出した修正提案を取り下げる（POST /notes/{id}/edit-suggestions/{sid}/withdraw）。
 * 同じ人のものでも、ほかのトークンが出した案は、ないときと同じ not_found
 */
export const withdrawSuggestion = (
  deps: Pick<SuggestionDeps, 'suggestions' | 'notes' | 'clock'>,
  viewer: TokenViewer,
  noteId: string,
  id: string,
): Promise<CloseSuggestionResult> =>
  close<never>(
    deps,
    viewer,
    noteId,
    id,
    { outcome: 'withdrawn', reply: null },
    (note, { origin }) =>
      canReadDraft(note, viewer) && isSameSender(origin, senderOf(viewer))
        ? null
        : { kind: 'not_found' },
  );

/** 読者として送った修正提案を取り下げる（POST /notes/{id}/reader-suggestions/{sid}/withdraw）。いまノートを読めなければ not_found */
export const withdrawReaderSuggestion = (
  deps: Pick<SuggestionDeps, 'suggestions' | 'notes' | 'clock'>,
  viewer: SessionViewer,
  noteId: string,
  id: string,
): Promise<CloseSuggestionResult> =>
  close<never>(
    deps,
    viewer,
    noteId,
    id,
    { outcome: 'withdrawn', reply: null },
    (note, suggestion) =>
      isReadBy(note, viewer) && isOwn(viewer, suggestion) ? null : { kind: 'not_found' },
  );

/** 案を閉じる。もう同じ形と返事で閉じていれば、変えずに成功にする（応答だけが届かなかった送り直し）。返事が違えば、届かない返事を書いた人に分かるよう断る */
async function close<R extends { kind: string }>(
  deps: Pick<SuggestionDeps, 'suggestions' | 'notes' | 'clock'>,
  viewer: Viewer,
  noteId: string,
  id: string,
  { outcome, reply }: Pick<SuggestionClosing, 'outcome' | 'reply'>,
  /** 閉じてよければ null。だめなら、その理由 */
  deny: (note: NoteForSuggestion, suggestion: Suggestion) => R | { kind: 'not_found' } | null,
): Promise<CloseSuggestionResult | R> {
  const seen = await deps.suggestions.find(noteId, id);
  if (seen === null || !(await isShown(deps, viewer, seen))) return { kind: 'not_found' };
  type Decision = CloseSuggestionResult | R;
  const closed = await deps.suggestions.close<Decision>(
    noteId,
    id,
    (note, suggestion): SuggestionClosing | Decision => {
      if (note === null || suggestion === null) return { kind: 'not_found' };
      const denied = deny(note, suggestion);
      if (denied !== null) return denied;
      const { status } = suggestion;
      if (status === 'open') return { outcome, reply, by: viewer.userId, at: deps.clock.now() };
      if (status === outcome && suggestion.reply === reply) return { kind: 'closed', suggestion };
      return { kind: 'already_closed', suggestion };
    },
  );
  return 'kind' in closed ? closed : { kind: 'closed', suggestion: closed };
}
