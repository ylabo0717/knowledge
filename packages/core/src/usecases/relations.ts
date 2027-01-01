import { canManage, type NoteDraft, type PublishedNote, type Viewer } from '../domain/note.js';
import {
  NOTE_RELATIONS_MAX,
  type NoteRelation,
  type RelationContent,
  relationKey,
} from '../domain/relation.js';
import {
  type AskedPlace,
  type RelationPlaces,
  relationPlacesIn,
} from '../domain/relation-place.js';
import { getDraft, headingsOf, type NoteDeps, type UpdateNoteResult, writeDraft } from './notes.js';
import { publishedPlaces } from './published-places.js';

type RelationDeps = Pick<NoteDeps, 'notes' | 'markdown'>;

/** 下書きの関係。根拠の節と文が、起点（いまの下書き）と相手（公開中の版）にいまもあるか。どちらかになければ、公開しても見せない */
export interface DraftRelation {
  relation: NoteRelation;
  sourceFound: boolean;
  /**
   * 相手のノート。非公開になった、消えたなどで読めなければ null。相手が分かるもの（題・ID・根拠の文）は伝えないが、
   * 数の上限に入り、書き手が外せるように、関係があることは伝える
   */
  target: (PublishedNote & { found: boolean }) | null;
}

/** ほかのノートが付け、付けられた側の持ち主が外した関係。note は付けたノート。どちらかの根拠がいまの公開中の版になければ、戻しても見せない */
export interface HiddenRelation extends PublishedNote {
  relation: NoteRelation;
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
  /** 節を指していない文が、起点の下書きのいくつかの節にある */
  | 'source_evidence_ambiguous'
  /** 相手の公開中の版に、その節か文がない */
  | 'target_evidence_not_found'
  /** 節を指していない文が、相手の公開中の版のいくつかの節にある */
  | 'target_evidence_ambiguous'
  /** 例外には、当てはまる条件が要る */
  | 'condition_required'
  /** 同じ種類・条件・節・相手の関係がもうある */
  | 'duplicate';

/** 付けようとした関係のうち、付けられないもの。index は渡した並びの添字 */
export interface RelationProblem {
  index: number;
  reason: RelationProblemReason;
}

/** 付ける関係。根拠の節を省けば、文のある節にする。相手の revision は付ける人が読んだ版で、null なら公開中の版が何でもよい */
export type NewRelation = Pick<RelationContent, 'kind' | 'condition'> & {
  source: AskedPlace;
  target: AskedPlace & { noteId: string; revision: number | null };
};

export interface RelationChanges {
  add: readonly NewRelation[];
  /** 外す関係の ID。もうないものは無視する */
  remove: readonly string[];
}

export type RelationRefusal =
  { kind: 'refused'; problems: RelationProblem[] } | { kind: 'too_many' } | { kind: 'too_complex' };

export type ChangeRelationsResult =
  | Exclude<UpdateNoteResult, { kind: 'updated' }>
  | { kind: 'updated'; draft: NoteDraft; relations: DraftRelation[] }
  | RelationRefusal;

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
  if (draft.relations.length === 0) return { kind: 'found', draft, relations: [] };
  const places = await draftPlaces(deps, viewer, draft);
  if (places === null) return { kind: 'too_complex' };
  return { kind: 'found', draft, relations: await described(deps, viewer, draft, places) };
}

/**
 * 下書きに関係を付け、外す（PATCH /notes/{id}/draft/relations）。直すときは、外して付け直す変更を 1 度に送る。1 つでも付けられなければ、何も書かない。版とセッションの扱い、断り方は updateNote と同じ。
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
  const next = draft && (await withRelations(deps, viewer, draft, changes));
  const result = await writeDraft<RelationRefusal>(deps, viewer, id, expectedVersion, () => {
    // 読んだあとに書けるようになったか、版が進んだ
    if (next === null) return 'conflict';
    return next.kind === 'ready' ? { relations: next.relations } : next;
  });
  if (result.kind !== 'updated') return result;
  if (next?.kind !== 'ready') throw new Error('確かめていない関係を書きました');
  return { ...result, relations: await described(deps, viewer, result.draft, next.sourcePlaces) };
}

/**
 * ほかのノートがこのノートに付けた関係を、このノートから外す（hidden が true）か戻す（false）
 * （PUT / DELETE /notes/{id}/relations/{relationId}/hidden）。外せるのは持ち主だけで、何度送っても同じ結果になる。
 * 関係を付けたノートと、その側での見え方は変えない。付いていない関係か、付けたノートを読めなければ null（読めないノートがあることを伝えない）。
 * 戻すときは、もう付いていない関係でも成功にする
 */
export async function hideRelation(
  { notes }: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
  relationId: string,
  hidden: boolean,
): Promise<{ hidden: boolean } | null> {
  if (hidden) {
    const relations = await notes.listRelations(id, viewer.userId);
    const received = relations.some(
      ({ direction, relation }) => direction === 'incoming' && relation.id === relationId,
    );
    if (!received) return null;
  }
  return (await notes.setRelationHidden(id, viewer.userId, relationId, hidden)) ? { hidden } : null;
}

/**
 * ほかのノートが付けた関係のうち、持ち主がこのノートから外したもの（戻す関係を選べるようにする）。戻せるのは持ち主だけなので、
 * ほかの人には何も挙げない。付けたノートを持ち主が読めなくなったものと、もう付いていないものも挙げない。下書きを読めなければ null
 */
export async function listHiddenRelations(
  deps: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  id: string,
): Promise<HiddenRelation[] | null> {
  const draft = await getDraft(deps, viewer, id);
  if (draft === null) return null;
  if (!canManage(draft, viewer)) return [];
  const removed = (await deps.notes.listRelations(id, viewer.userId)).filter((r) => r.hidden);
  if (removed.length === 0) return [];
  const placesOf = publishedPlaces(deps.notes, viewer);
  const own = await placesOf(id);
  const hidden: HiddenRelation[] = [];
  for (const { note, revision, relation } of removed) {
    const other = await placesOf(note.id);
    hidden.push({
      note,
      revision,
      relation,
      sourceFound: other !== null && other.find(relation.source) !== null,
      targetFound: own !== null && own.find(relation.target) !== null,
    });
  }
  return hidden;
}

/** 提案された関係を、いまの下書きと相手に照らした結果。note は相手のノート */
export interface ReviewedRelation extends PublishedNote {
  /** いま付けられない理由。付けられれば null。too_complex は、下書きの見出しが分からず確かめられない */
  problem: RelationProblemReason | 'too_complex' | null;
}

/**
 * 提案された関係を、いまの下書きと相手に照らす。付けられるかは open だけを確かめ、閉じた案の closed には相手だけを添える。
 * viewer が相手を読めなくなったものは返さない（相手の題も根拠も伝えない）
 */
export async function reviewRelations(
  deps: RelationDeps,
  viewer: Viewer,
  draft: NoteDraft,
  { open, closed }: Record<'open' | 'closed', readonly RelationContent[]>,
): Promise<Map<RelationContent, ReviewedRelation>> {
  const ids = [...new Set([...open, ...closed].map(({ target }) => target.noteId))];
  const reviewed = new Map<RelationContent, ReviewedRelation>();
  if (ids.length === 0) return reviewed;
  const check = open.length > 0 ? await relationCheck(deps, viewer, draft, draft.relations) : null;
  for (const note of await deps.notes.findSummaries(ids, viewer.userId)) {
    const { revision } = note;
    if (revision === null) continue;
    const isTarget = ({ target }: RelationContent) => target.noteId === note.id;
    // 相手ごとに確かめるので、同じ相手の本文は 1 度だけ読む
    for (const relation of open.filter(isTarget)) {
      const found = check && (await check.place(atPublished(relation)));
      const problem = found === null ? 'too_complex' : typeof found === 'string' ? found : null;
      reviewed.set(relation, { note, revision, problem });
    }
    for (const relation of closed.filter(isTarget)) {
      reviewed.set(relation, { note, revision, problem: null });
    }
  }
  return reviewed;
}

/** 提案を出したときの版ではなく、いま公開中の版の相手に付ける関係 */
export const atPublished = (relation: RelationContent): NewRelation => ({
  ...relation,
  target: { ...relation.target, revision: null },
});

/** いまの下書きの本文から根拠を探す関数。変換しきれず見出しが分からなければ null */
async function draftPlaces(
  deps: Pick<NoteDeps, 'markdown'>,
  viewer: Viewer,
  { body }: NoteDraft,
): Promise<RelationPlaces | null> {
  const headings = await headingsOf(deps, viewer, body);
  return headings && relationPlacesIn({ body, headings });
}

/** kept が付いている下書きに、関係を付けられるかを確かめる関数。書き手が付けるときも、提案を出すとき・見るとき・反映するときも、同じ決まりにする */
async function relationCheck(
  deps: RelationDeps,
  viewer: Viewer,
  draft: NoteDraft,
  kept: readonly NoteRelation[],
) {
  const sourcePlaces = await draftPlaces(deps, viewer, draft);
  if (sourcePlaces === null) return null;
  const placesOf = publishedPlaces(deps.notes, viewer);
  const keys = new Set(kept.map(relationKey));
  /** 付けられない理由か、根拠をそろえた関係 */
  const place = async (relation: NewRelation): Promise<RelationProblemReason | RelationContent> => {
    const places = await checked(draft.id, sourcePlaces, placesOf, relation);
    if (typeof places === 'string') return places;
    const placed = { kind: relation.kind, condition: relation.condition, ...places };
    return keys.has(relationKey(placed)) ? 'duplicate' : placed;
  };
  return { sourcePlaces, keys, place };
}

/**
 * 下書きに付いている関係に changes を当てたもの。足すものだけを確かめるので、根拠のなくなった関係が残っていても、ほかの関係は変えられる。
 * 1 つでも付けられなければ、付けられないものをすべて挙げる
 */
export async function withRelations(
  deps: RelationDeps & Pick<NoteDeps, 'ids'>,
  viewer: Viewer,
  draft: NoteDraft,
  { add, remove }: RelationChanges,
): Promise<
  { kind: 'ready'; relations: NoteRelation[]; sourcePlaces: RelationPlaces } | RelationRefusal
> {
  const kept = draft.relations.filter(({ id }) => !remove.includes(id));
  if (kept.length + add.length > NOTE_RELATIONS_MAX) return { kind: 'too_many' };
  const check = await relationCheck(deps, viewer, draft, kept);
  if (check === null) return { kind: 'too_complex' };
  const problems: RelationProblem[] = [];
  const added: NoteRelation[] = [];
  for (const [index, relation] of add.entries()) {
    const placed = await check.place(relation);
    if (typeof placed === 'string') {
      problems.push({ index, reason: placed });
      continue;
    }
    check.keys.add(relationKey(placed));
    added.push({ id: deps.ids.newId(), ...placed });
  }
  if (problems.length > 0) return { kind: 'refused', problems };
  return { kind: 'ready', relations: [...kept, ...added], sourcePlaces: check.sourcePlaces };
}

/** 関係を付けられない理由か、そろえた根拠 */
async function checked(
  draftId: string,
  sourcePlaces: RelationPlaces,
  placesOf: ReturnType<typeof publishedPlaces>,
  { kind, condition, source, target }: NewRelation,
): Promise<RelationProblemReason | Pick<NoteRelation, 'source' | 'target'>> {
  if (target.noteId === draftId) return 'self';
  if (kind === 'exception_to' && condition === null) return 'condition_required';
  const from = sourcePlaces.locate(source);
  if (typeof from === 'string') return `source_evidence_${from}`;
  const places = await placesOf(target.noteId);
  if (places === null) return 'target_not_found';
  const { revision } = places;
  if (target.revision !== null && target.revision !== revision) return 'target_changed';
  const to = places.locate(target);
  if (typeof to === 'string') return `target_evidence_${to}`;
  return {
    source: { heading: from.heading?.anchor ?? null, evidence: from.text },
    target: {
      noteId: target.noteId,
      revision,
      heading: to.heading?.anchor ?? null,
      evidence: to.text,
    },
  };
}

/** 下書きの関係に、相手のノートと、根拠がいまもあるかを添える。viewer に読めない相手は target を null にする */
async function described(
  { notes }: Pick<NoteDeps, 'notes'>,
  viewer: Viewer,
  { relations }: NoteDraft,
  sourcePlaces: RelationPlaces,
): Promise<DraftRelation[]> {
  const ids = [...new Set(relations.map(({ target }) => target.noteId))];
  const summaries = new Map(
    (await notes.findSummaries(ids, viewer.userId)).map((note) => [note.id, note]),
  );
  const placesOf = publishedPlaces(notes, viewer);
  const found: DraftRelation[] = [];
  for (const relation of relations) {
    const note = summaries.get(relation.target.noteId);
    const places = note && (await placesOf(note.id));
    found.push({
      relation,
      sourceFound: sourcePlaces.find(relation.source) !== null,
      target: places
        ? { note, revision: places.revision, found: places.find(relation.target) !== null }
        : null,
    });
  }
  return found;
}
