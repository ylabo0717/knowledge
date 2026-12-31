import type { NoteDraft, PublishedNote, Viewer } from '../domain/note.js';
import { NOTE_RELATIONS_MAX, type NoteRelation, relationKey } from '../domain/relation.js';
import { relationPlacesIn } from '../domain/relation-place.js';
import { getDraft, headingsOf, type NoteDeps, type UpdateNoteResult, writeDraft } from './notes.js';

type RelationDeps = Pick<NoteDeps, 'notes' | 'markdown'>;

/** 下書きの関係と、相手のノート。相手を読めない人には返さない */
export interface DraftRelation extends PublishedNote {
  relation: NoteRelation;
  /** 起点（いまの下書き）と相手（公開中の版）に、根拠の節と文がいまもあるか。どちらかがなければ、公開しても見せない */
  sourceFound: boolean;
  targetFound: boolean;
}

/** 関係を付けられない理由 */
export type RelationProblemReason =
  /** 自分自身への関係 */
  | 'self'
  /** 相手のノートがないか、付ける人に読めないか、まだ公開されていない */
  | 'target_not_found'
  /** 相手が公開し直されて、付ける人が読んだ版ではなくなった */
  | 'target_changed'
  /** 起点の下書きに、その節か文がない */
  | 'source_evidence_not_found'
  /** 相手の公開中の版に、その節か文がない */
  | 'target_evidence_not_found'
  /** 例外には、当てはまる条件が要る */
  | 'condition_required'
  /** 同じ種類・条件・節・相手の関係がもうある */
  | 'duplicate';

/** 付けようとした関係のうち、付けられないもの。index は渡した並びの添字 */
export interface RelationProblem {
  index: number;
  reason: RelationProblemReason;
}

export interface RelationChanges {
  add: readonly Omit<NoteRelation, 'id'>[];
  /** 外す関係の ID。もうないものは無視する */
  remove: readonly string[];
}

export type ChangeRelationsResult =
  | Exclude<UpdateNoteResult, { kind: 'updated' }>
  | { kind: 'updated'; draft: NoteDraft; relations: DraftRelation[] }
  | { kind: 'refused'; problems: RelationProblem[] }
  | { kind: 'too_many' }
  | { kind: 'too_complex' };

/** 下書きの関係（GET /notes/{id}/draft/relations）。読めるのは下書きを読める人だけ。変換しきれず見出しが分からなければ too_complex */
export async function getDraftRelations(
  deps: RelationDeps,
  viewer: Viewer,
  id: string,
): Promise<
  | { kind: 'found'; draft: NoteDraft; relations: DraftRelation[] }
  | { kind: 'not_found' }
  | { kind: 'too_complex' }
> {
  const draft = await getDraft(deps, viewer, id);
  if (draft === null) return { kind: 'not_found' };
  const places = await draftPlaces(deps, viewer, draft);
  if (places === null) return { kind: 'too_complex' };
  return { kind: 'found', draft, relations: await described(deps, viewer, draft, places) };
}

/**
 * 下書きに関係を付け、外す（PATCH /notes/{id}/draft/relations）。直すときは、外して付け直す変更を 1 度に送る。書き手が付けるときも、
 * AI の提案を採用するときも、これを使う。1 つでも付けられなければ、何も書かない。版とセッションの扱い、断り方は updateNote と同じ。
 * 相手のノートは変えず、相手を読める人も増やさない
 */
export async function changeRelations(
  deps: RelationDeps & Pick<NoteDeps, 'clock' | 'ids'>,
  viewer: Viewer,
  id: string,
  expectedVersion: number,
  changes: RelationChanges,
): Promise<ChangeRelationsResult> {
  // 見出しの取り出しと相手の確かめは、行をロックする前に済ませる。ロックした行のバージョン番号が同じなら、本文も付いている関係も同じ
  const seen = await getDraft(deps, viewer, id);
  const draft = seen?.version === expectedVersion ? seen : null;
  const places = draft && (await draftPlaces(deps, viewer, draft));
  const next = draft && places && (await applied(deps, viewer, draft, places, changes));
  const result = await writeDraft<'refused' | 'too_complex'>(
    deps,
    viewer,
    id,
    expectedVersion,
    () => {
      // 読んだあとに書けるようになったか、版が進んだ
      if (draft === null) return 'conflict';
      if (next === null) return 'too_complex';
      return 'relations' in next ? next : 'refused';
    },
  );
  if (result === 'too_complex') return { kind: result };
  if (result === 'refused') {
    if (next === null || 'relations' in next) throw new Error('関係を付けられない理由がありません');
    return next;
  }
  if (result.kind !== 'updated') return result;
  if (places === null) throw new Error('下書きの見出しがありません');
  return { ...result, relations: await described(deps, viewer, result.draft, places) };
}

type FindPlace = ReturnType<typeof relationPlacesIn>;

/** いまの下書きの本文から根拠を探す関数。変換しきれず見出しが分からなければ null */
async function draftPlaces(
  deps: Pick<NoteDeps, 'markdown'>,
  viewer: Viewer,
  { body }: NoteDraft,
): Promise<FindPlace | null> {
  const headings = await headingsOf(deps, viewer, body);
  return headings && relationPlacesIn({ body, headings });
}

/**
 * 下書きに付いている関係に changes を当てたもの。足すものだけを確かめるので、根拠のなくなった関係が残っていても、ほかの関係は変えられる。
 * 1 つでも付けられなければ、付けられないものをすべて挙げる
 */
async function applied(
  deps: Pick<NoteDeps, 'notes' | 'ids'>,
  viewer: Viewer,
  draft: NoteDraft,
  sourcePlace: FindPlace,
  { add, remove }: RelationChanges,
): Promise<
  { relations: NoteRelation[] } | Extract<ChangeRelationsResult, { kind: 'refused' | 'too_many' }>
> {
  const kept = draft.relations.filter(({ id }) => !remove.includes(id));
  if (kept.length + add.length > NOTE_RELATIONS_MAX) return { kind: 'too_many' };
  const keys = new Set(kept.map(relationKey));
  const problems: RelationProblem[] = [];
  const added: NoteRelation[] = [];
  for (const [index, relation] of add.entries()) {
    const places = await checked(deps, viewer, draft.id, sourcePlace, relation);
    const key = relationKey(relation);
    if (typeof places === 'string') problems.push({ index, reason: places });
    else if (keys.has(key)) problems.push({ index, reason: 'duplicate' });
    else {
      keys.add(key);
      const { kind, condition } = relation;
      added.push({ id: deps.ids.newId(), kind, condition, ...places });
    }
  }
  return problems.length > 0 ? { kind: 'refused', problems } : { relations: [...kept, ...added] };
}

/** 関係を付けられない理由か、そろえた根拠。相手の本文は長いことがあるので、1 件ずつ読む */
async function checked(
  { notes }: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  draftId: string,
  sourcePlace: FindPlace,
  { kind, condition, source, target }: Omit<NoteRelation, 'id'>,
): Promise<RelationProblemReason | Pick<NoteRelation, 'source' | 'target'>> {
  if (target.noteId === draftId) return 'self';
  if (kind === 'exception_to' && condition === null) return 'condition_required';
  const from = sourcePlace(source);
  if (from === null) return 'source_evidence_not_found';
  const [body] = await notes.findPublishedBodies([target.noteId], viewer.userId);
  if (body === undefined) return 'target_not_found';
  if (body.revision !== target.revision) return 'target_changed';
  const to = relationPlacesIn(body)(target);
  if (to === null) return 'target_evidence_not_found';
  return {
    source: { heading: source.heading, evidence: from.evidence },
    target: { ...target, evidence: to.evidence },
  };
}

/** 下書きの関係に、相手のノートと、根拠がいまもあるかを添える。viewer に読めない相手のものは除く（関係があることも知らせない） */
async function described(
  { notes }: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  { relations }: NoteDraft,
  sourcePlace: FindPlace,
): Promise<DraftRelation[]> {
  const ids = [...new Set(relations.map(({ target }) => target.noteId))];
  const summaries = new Map(
    (await notes.findSummaries(ids, viewer.userId)).map((note) => [note.id, note]),
  );
  const found: DraftRelation[] = [];
  for (const relation of relations) {
    const note = summaries.get(relation.target.noteId);
    const [body] = await notes.findPublishedBodies([relation.target.noteId], viewer.userId);
    if (note === undefined || body === undefined) continue;
    found.push({
      note,
      revision: body.revision,
      relation,
      sourceFound: sourcePlace(relation.source) !== null,
      targetFound: relationPlacesIn(body)(relation.target) !== null,
    });
  }
  return found;
}
