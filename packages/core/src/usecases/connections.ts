import {
  anchorsIn,
  type ConnectionFocus,
  type ConnectionMentions,
  type ConnectionRelation,
  type ConnectionSuggestion,
  codeKey,
  connectionFocus,
  connectionReasonsFrom,
  connectionRelations,
  type FoundNote,
  type Mention,
  mentionsIn,
  type PublishedRelation,
  rankCandidates,
  type TypedRelation,
} from '../domain/connection.js';
import type { LinkContext, Note, PublishedNote, Viewer } from '../domain/note.js';
import type { RelationKind } from '../domain/relation.js';
import { relationPlacesIn } from '../domain/relation-place.js';
import { sharedTagNames, type TagKey, tagKey } from '../domain/tag.js';
import type { NoteRepository, SearchCursor, SearchIndex } from '../ports/index.js';
import { getNote } from './notes.js';
import { publishedPlaces } from './published-places.js';

/**
 * 一度に相手の本文と照らす、種類のある関係の数の上限。1 件ずつ相手の本文を読むので、多くのノートから付けられ、根拠のなくなったものが
 * 続くノートでも、手間を抑える
 */
const CHECKED_RELATIONS_MAX = 50;

const NO_MENTIONS: ConnectionMentions = { titles: new Map(), codes: [], codesOmitted: false };

/** つながりの操作が使う接続口。同じコードのあるノートは、検索の索引で探す */
export interface ConnectionDeps {
  notes: NoteRepository;
  search: SearchIndex;
}

export interface ConnectionQuery {
  id: string;
  /** 読む人が読んだ、起点の版の番号 */
  revision: number;
  /** 起点の節の見出しのアンカー。省けばノート全体 */
  heading?: string | undefined;
  /** 求める関係の種類と、起点から見た向き。どちらかを指定すれば、両方に合う種類のある関係だけを返す */
  relationKinds?: readonly RelationKind[] | undefined;
  direction?: TypedRelation['direction'] | undefined;
  /** typedRelations と relations と suggestions を合わせて返す最大の件数 */
  limit: number;
}

export type ListConnectionsResult =
  | {
      kind: 'found';
      /** 起点。heading は求めた節の見出しで、ノート全体なら null */
      source: PublishedNote & { heading: LinkContext['heading'] };
      typedRelations: TypedRelation[];
      relations: ConnectionRelation[];
      suggestions: ConnectionSuggestion[];
      truncated: boolean;
    }
  | { kind: 'not_found' }
  /** 起点の公開中の版が、読む人の読んだ版ではない。revision はいまの公開中の版の番号 */
  | { kind: 'revision_changed'; revision: number }
  | { kind: 'heading_not_found' };

/**
 * ノートか節のつながり（GET /notes/{id}/connections）。求めた節（heading を省けばノート全体）の種類のある関係（どちら向きも）、
 * 中から書いたリンク、候補、残りの関係（このノートへのリンクと、節を特定できないリンク）の順に、合わせて limit 件まで返す。種類のある関係は、
 * リンクと候補があれば limit の半分までにする。種類か向きを指定すれば、合う種類のある関係だけを返す。起点を読めるかは getNote と同じで、相手は一覧（listNotes）に並ぶ
 * 公開済みのノートだけ。truncated も、いま読める相手だけで数えて決める（索引に残った、もう読めないノートがあることを伝えない）。
 * 途中で起点が公開し直されると、読んだ節と新しいリンクが混ざるので、最後にいまの版を確かめ直す。閲覧としては記録しない
 */
export async function listConnections(
  deps: ConnectionDeps,
  viewer: Viewer,
  { id, revision, heading, relationKinds, direction, limit }: ConnectionQuery,
): Promise<ListConnectionsResult> {
  const source = await getNote(deps, viewer, id);
  if (source === null) return { kind: 'not_found' };
  if (source.revision !== revision) return { kind: 'revision_changed', revision: source.revision };
  const focus = connectionFocus(source, heading);
  if (focus === null) return { kind: 'heading_not_found' };

  // 種類か向きを求められたら、確かめた関係だけを答える。求めていないリンクと候補で件数を埋めず、確かめていないものを混ぜない
  const typedOnly = relationKinds !== undefined || direction !== undefined;
  const mentions = typedOnly ? NO_MENTIONS : mentionsIn(source.body, focus.range);
  const [declared, links, backlinks, titled] = await Promise.all([
    deps.notes.listRelations(source.id, viewer.userId),
    typedOnly ? [] : deps.notes.listOutgoingLinks(source.id, viewer.userId),
    typedOnly ? [] : deps.notes.listBacklinks(source.id, viewer.userId),
    deps.notes.findPublishedByTitles([...mentions.titles.keys()], viewer.userId),
  ]);
  // 書き手が確かめた関係は、リンクや候補より先に並べる。残りがあるかを知るために 1 件多く確かめる
  const { found: typed, omitted } = await confirmed(
    deps,
    viewer,
    source,
    focus,
    declared.filter(
      (d) =>
        (relationKinds?.includes(d.relation.kind) ?? true) &&
        (direction === undefined || d.direction === direction),
    ),
    limit + 1,
  );
  // ほかの多くのノートから関係を付けられても、起点から書いたリンクと候補を押し出さないよう、半分は空けておく
  const room = limit - Math.min(typed.length, Math.ceil(limit / 2));
  const relations = connectionRelations(source, focus, links, backlinks);
  // 起点へのリンクは節によらず同じで数も多いことがあるので、起点の文字から見つけた候補を押し出さないよう後に回す
  const isRequested = (r: ConnectionRelation) =>
    r.direction === 'outgoing' && (focus.heading === null || r.scope === 'section');
  const requested = relations.filter(isRequested);
  const around = relations.filter((r) => !isRequested(r));

  // 位置が分からず、節の中か決められないリンクの相手も、リンクのない候補には入れない
  const linked = relations.filter((r) => r.direction === 'outgoing');
  const excluded = new Set([source.id, ...[...typed, ...linked].map((r) => r.note.id)]);
  const first = requested.slice(0, room);
  // 候補を置ける件数と、残りがあるかを知るための 1 件
  const enough = room - first.length + 1;
  const found = await findCandidates(deps, viewer, source, mentions, titled, excluded, enough);
  const candidates = rankCandidates(source.tags, mentions, found);

  const picked = candidates.slice(0, room - first.length);
  const typedRelations = typed.slice(0, limit - first.length - picked.length);
  const last = around.slice(0, limit - typedRelations.length - first.length - picked.length);
  const suggestions = await withReasons(deps, viewer, source, mentions, picked, titled);

  const [current] = await deps.notes.findSummaries([source.id], viewer.userId);
  if (current === undefined || current.revision === null) return { kind: 'not_found' };
  if (current.revision !== revision) {
    return { kind: 'revision_changed', revision: current.revision };
  }
  return {
    kind: 'found',
    source: { note: current, revision, heading: focus.heading },
    typedRelations,
    relations: [...first, ...last],
    suggestions,
    truncated:
      omitted ||
      mentions.codesOmitted ||
      typed.length + requested.length + candidates.length + around.length > limit,
  };
}

/**
 * 公開中の版に付いている関係のうち、focus の節にあって、根拠の節と文がどちらのノートのいまの公開中の版にもあるものを、enough 件そろうまで選ぶ。
 * 本文が変わって根拠のなくなった関係は、意味が変わったかもしれないので返さない。調べている間に公開し直された相手のものも除く。
 * 相手の本文と照らすのは CHECKED_RELATIONS_MAX 件までで、omitted は、そろう前に上限に届いて照らさなかった関係があるか
 */
async function confirmed(
  { notes }: Pick<ConnectionDeps, 'notes'>,
  viewer: Viewer,
  source: Note,
  { heading, range }: ConnectionFocus,
  declared: readonly PublishedRelation[],
  enough: number,
): Promise<{ found: TypedRelation[]; omitted: boolean }> {
  if (declared.length === 0) return { found: [], omitted: false };
  const anchors = anchorsIn(source, range);
  const ownPlace = relationPlacesIn(source).find;
  const placesOf = publishedPlaces(notes, viewer);
  const found: TypedRelation[] = [];
  let checked = 0;
  for (const { note, revision, direction, relation, hidden } of declared) {
    if (found.length >= enough) break;
    // 付けられたノートの持ち主が外したものは、ないものとして扱う
    if (hidden) continue;
    const { id, source: from, target: to, kind, condition } = relation;
    const [here, there] = direction === 'outgoing' ? [from, to] : [to, from];
    if (heading !== null && !anchors.has(here.heading ?? '')) continue;
    const ownFound = ownPlace(here);
    if (ownFound === null) continue;
    if (checked === CHECKED_RELATIONS_MAX) return { found, omitted: true };
    checked += 1;
    const places = await placesOf(note.id);
    const otherFound = places?.revision === revision ? places.find(there) : null;
    if (otherFound === null) continue;
    const own = { noteId: source.id, revision: source.revision, ...ownFound };
    const other = { noteId: note.id, revision, ...otherFound };
    const evidence =
      direction === 'outgoing'
        ? { sourceEvidence: own, targetEvidence: other }
        : { sourceEvidence: other, targetEvidence: own };
    found.push({ id, note, revision, kind, direction, condition, ...evidence });
  }
  return { found, omitted: false };
}

/**
 * 起点の言及から、excluded を除いた候補を集める。題で言及したノートはすべて、同じコードのあるノートはコードごとに、候補の並び
 * （rankCandidates）の先頭から enough 件そろうところまで。共通のタグがあるものは先に並ぶので、同じコードのノートが多くても漏れないよう別に探す
 */
async function findCandidates(
  deps: ConnectionDeps,
  viewer: Viewer,
  source: Note,
  { titles, codes }: ConnectionMentions,
  titled: readonly PublishedNote[],
  excluded: ReadonlySet<string>,
  enough: number,
): Promise<FoundNote[]> {
  const byTitle = titled
    .filter(({ note }) => !excluded.has(note.id))
    .map((target) => {
      const text = target.note.title;
      return { ...target, mention: { text, at: titles.get(text) ?? 0 } };
    });
  const tagFilters = source.tags.length > 0 ? [source.tags.map(tagKey), undefined] : [undefined];
  const byCode = await Promise.all(
    codes.flatMap((code) =>
      tagFilters.map((anyTagOf) => findByCode(deps, viewer, code, anyTagOf, excluded, enough)),
    ),
  );
  return [...byTitle, ...byCode.flat()];
}

/**
 * コードを題か、本文の読む画面に出るところに持つノートを、題にあるもの、古いとしていないものが先の、公開した日時の新しい順に、excluded を除いて enough 件そろうか
 * 尽きるまで索引から引く。anyTagOf を渡せば、そのタグのどれかが付いたものだけ。索引に残った、もう読めないノートは除くので、1 ページの件数がそろわなくても続きを読む。
 * 索引の版が公開中の版と違うノートは、コードがいまもあるか分からないので、索引が追いつくまで候補にしない（本文を読んで確かめると、コードと候補の数だけ
 * 長い本文を読むことになる）
 */
async function findByCode(
  deps: ConnectionDeps,
  viewer: Viewer,
  code: Mention,
  anyTagOf: readonly TagKey[] | undefined,
  excluded: ReadonlySet<string>,
  enough: number,
): Promise<FoundNote[]> {
  const found: FoundNote[] = [];
  let after: SearchCursor | undefined;
  do {
    const page = await deps.search.findByErrorCode({
      code: codeKey(code.text),
      readableBy: viewer.userId,
      excluding: [...excluded],
      anyTagOf,
      after,
      limit: enough,
    });
    const listed = await deps.notes.findSummaries(
      page.hits.map(({ noteId }) => noteId),
      viewer.userId,
    );
    const byId = new Map(listed.map((note) => [note.id, note]));
    for (const { noteId, revision } of page.hits) {
      const note = byId.get(noteId);
      if (note?.revision === revision) found.push({ note, revision, mention: code });
    }
    after = page.next ?? undefined;
  } while (after !== undefined && found.length < enough);
  return found;
}

/**
 * 選んだ候補に、公開中の版の本文から取り出した理由と根拠を付ける。候補を見つけたあとに公開し直された相手は、題と本文の版がそろわないので除く
 */
async function withReasons(
  deps: Pick<ConnectionDeps, 'notes'>,
  viewer: Viewer,
  source: Note,
  mentions: ConnectionMentions,
  candidates: readonly PublishedNote[],
  titled: readonly PublishedNote[],
): Promise<ConnectionSuggestion[]> {
  if (candidates.length === 0) return [];
  const reasonsFor = connectionReasonsFrom(source, mentions);
  const suggestions: ConnectionSuggestion[] = [];
  // 1 件ずつ読む。長い本文をまとめて持たず、本文を読み解く合間に、ほかの人の要求も進む
  for (const { note, revision } of candidates) {
    const [body] = await deps.notes.findPublishedBodies([note.id], viewer.userId);
    if (body?.revision !== revision) continue;
    const sameTitle = titled.some((t) => t.note.title === note.title && t.note.id !== note.id);
    const reasons = reasonsFor({ ...body, title: note.title }, sameTitle);
    if (reasons.length === 0) continue;
    const sharedTags = sharedTagNames(source.tags, note.tags);
    suggestions.push({ note, revision, sharedTags, reasons });
  }
  return suggestions;
}
