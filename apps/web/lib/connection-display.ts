import type { Words } from '../i18n/words';
import type { NoteConnections } from './api';
import { sectionLinkPath } from './section-link';

/** 読む画面の「この節の関連」の、つながりの見せ方。何を、なぜ読むかを、応答の根拠だけから言葉にする */

type Relation = NoteConnections['relations'][number];
type Reason = NoteConnections['suggestions'][number]['reasons'][number];
type Evidence = NonNullable<Relation['evidence']>;
type TypedRelation = NoteConnections['typedRelations'][number];

/** 根拠の文（Markdown の原文の 1 行）が見出しの行か */
const HEADING_LINE = /^#{1,6}\s/;

/** 1 つの節の見出しの下に見せる関係の数。残りは「この節の関連」にすべて出る */
export const SECTION_LINES_MAX = 3;

/** 根拠の文と、それがどこにあるか */
export interface EvidenceView {
  /**
   * 「このノートの「手順」」「相手のノートの「対処」」。最初の見出しより前なら、どちらのノートかだけ。
   * いま見ている節そのものなら、書くまでもないので null
   */
  where: string | null;
  /** その節。here はいま読んでいるページの中の見出し、note はほかのノートの節。最初の見出しより前なら null */
  link: { kind: 'here'; anchor: string } | { kind: 'note'; href: string } | null;
  /** リンクだけの行と見出しの行（節の名前と同じことを繰り返す）なら空文字列 */
  text: string;
}

/** なぜつながるか */
export interface ReasonView {
  label: string;
  evidence: EvidenceView[];
  /** ほかのノートがこのノートに付けた関係の ID。このノートの持ち主が外せる。ほかの理由にはない */
  receivedId?: string;
}

export interface ConnectionView {
  note: Relation['note'];
  /** 相手のどの節を読むかが分かればその節、分からなければノート */
  href: string;
  reasons: ReasonView[];
}

export interface ConnectionGroup {
  /** 種類のある関係・リンク先・候補・リンク元 */
  kind: 'typed' | 'outgoing' | 'suggested' | 'incoming';
  items: ConnectionView[];
}

/** 種類のある関係の根拠を、このノートの側（own）と相手の側（other）に分ける */
export const ownEvidence = ({ direction, sourceEvidence, targetEvidence }: TypedRelation) =>
  direction === 'outgoing'
    ? { own: sourceEvidence, other: targetEvidence }
    : { own: targetEvidence, other: sourceEvidence };

/** 種類のある関係を、このノートかこの節から見た言葉にする。「このノートの例外：共有しているとき」 */
export function typedLabel(
  { kind, direction, condition }: Pick<TypedRelation, 'kind' | 'direction' | 'condition'>,
  range: 'note' | 'section',
  t: Words<'Connections'>,
): string {
  const label = t(`typed.${direction}.${kind}`, { range });
  return condition === null ? label : t('typed.when', { label, condition });
}

/**
 * つながりを、書き手が確かめた種類のある関係・このノートから書いたリンク・候補・このノートへのリンクに分ける（空の組は返さない）。
 * このノートへのリンクは節によらず同じで、数も多いことがあるので、節に固有の候補より後に置く
 */
export function connectionGroups(
  { source, typedRelations, relations, suggestions }: NoteConnections,
  t: Words<'Connections'>,
): ConnectionGroup[] {
  const range = source.heading === null ? 'note' : 'section';

  const evidenceView = ({ noteId, revision, heading, text: line }: Evidence): EvidenceView => {
    const text = HEADING_LINE.test(line) ? '' : line;
    const here = noteId === source.id;
    const owner = here ? 'here' : 'other';
    if (heading === null) return { where: t(`owner.${owner}`), link: null, text };
    const { anchor } = heading;
    if (here && anchor === source.heading?.anchor) return { where: null, link: null, text };
    return {
      where: t(`ownerSection.${owner}`, { text: heading.text }),
      link: here
        ? { kind: 'here', anchor }
        : { kind: 'note', href: sectionLinkPath(noteId, { revision, heading: anchor }) },
      text,
    };
  };
  /** 節への手掛かりも文もない根拠は、伝えることがないので除く */
  const evidenceViews = (found: (Evidence | null)[]) =>
    found
      .filter((e) => e !== null)
      .map(evidenceView)
      .filter((e) => e.link !== null || e.text !== '');

  const relationLabel = ({ direction, scope, evidence }: Relation): string => {
    if (direction === 'incoming') return t('relation.incoming');
    if (evidence === null) return t('relation.unknownSection');
    return t(`relation.${scope}`);
  };
  const relationView = (relation: Relation): ConnectionView => ({
    note: relation.note,
    href: notePath(relation.note, relation.direction === 'incoming' ? relation.evidence : null),
    reasons: [{ label: relationLabel(relation), evidence: evidenceViews([relation.evidence]) }],
  });

  /** 共通のタグは候補に 1 組なので、同じコードがいくつあっても、最初の 1 つ（first）にだけ添える */
  const reasonLabel = (reason: Reason, sharedTags: string[], first: boolean): string =>
    reason.kind === 'title_mention'
      ? t('mention', { range, sameTitle: reason.sameTitle ? 'yes' : 'no' })
      : t('identifier', {
          identifier: reason.identifier,
          first: String(first),
          count: sharedTags.length,
          tags: sharedTags.map((name) => t('tag', { name })).join(''),
        });
  const targetOf = (reason: Reason) =>
    reason.kind === 'same_identifier' ? reason.targetEvidence : null;

  const typedView = (relation: TypedRelation) => {
    const { own, other } = ownEvidence(relation);
    return {
      label: typedLabel(relation, range, t),
      evidence: evidenceViews([own, other]),
      ...(relation.direction === 'incoming' && { receivedId: relation.id }),
    };
  };
  // 同じ相手との関係がいくつもあれば、1 件にまとめて並べる
  const typed = new Map<string, ConnectionView>();
  for (const relation of typedRelations) {
    const { note } = relation;
    const view = typed.get(note.id);
    if (view) view.reasons.push(typedView(relation));
    else {
      const href = notePath(note, ownEvidence(relation).other);
      typed.set(note.id, { note, href, reasons: [typedView(relation)] });
    }
  }

  const groups: ConnectionGroup[] = [
    { kind: 'typed', items: [...typed.values()] },
    {
      kind: 'outgoing',
      items: relations.filter((r) => r.direction === 'outgoing').map(relationView),
    },
    {
      kind: 'suggested',
      items: suggestions.map(({ note, sharedTags, reasons }) => ({
        note,
        href: notePath(note, reasons.map(targetOf).find((e) => e?.heading) ?? null),
        reasons: reasons.map((reason) => ({
          label: reasonLabel(
            reason,
            sharedTags,
            reason === reasons.find(({ kind }) => kind === 'same_identifier'),
          ),
          evidence: evidenceViews([reason.evidence, targetOf(reason)]),
        })),
      })),
    },
    {
      kind: 'incoming',
      items: relations.filter((r) => r.direction === 'incoming').map(relationView),
    },
  ];
  return groups.filter((group) => group.items.length > 0);
}

/** 相手のノートのパス。target（相手のノートの根拠）の節が分かれば、その節へのリンク */
export function notePath(note: Relation['note'], target: Evidence | null): string {
  return target?.heading
    ? sectionLinkPath(note.id, { revision: target.revision, heading: target.heading.anchor })
    : `/notes/${encodeURIComponent(note.id)}`;
}
