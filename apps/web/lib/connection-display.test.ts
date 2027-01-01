import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import type { NoteConnections } from './api';
import { connectionGroups } from './connection-display';

const t = wordsIn('Connections');

const source = '0190c3a2-1111-7000-8000-00000000000a';
const other = '0190c3a2-1111-7000-8000-00000000000b';

type Relation = NoteConnections['relations'][number];
type Reason = NoteConnections['suggestions'][number]['reasons'][number];

const note: Relation['note'] = {
  id: other,
  number: 2,
  title: 'バッチの再起動',
  author: { id: 'u1', handle: 'hanako', displayName: '山田 花子', disabled: false },
  visibility: 'public',
  status: 'normal',
  aiGenerated: false,
  createdByType: 'human' as const,
  lastEditedByType: 'human' as const,
  updatedAt: '2026-12-14T01:00:00.000Z',
  url: `https://kb.example/notes/${other}`,
  revision: 4,
};

const here = {
  noteId: source,
  revision: 3,
  heading: { text: '対処', anchor: '対処' },
  text: 'ERR_42 が出たら「バッチの再起動」を試す。',
};
const there = {
  noteId: other,
  revision: 4,
  heading: { text: '原因', anchor: '原因' },
  text: 'ERR_42 は接続の上限で起きる。',
};

const outgoing: Relation = {
  kind: 'references',
  direction: 'outgoing',
  scope: 'section',
  note,
  evidence: here,
};
const incoming: Relation = { ...outgoing, direction: 'incoming', scope: 'note', evidence: there };
const mention: Reason = { kind: 'title_mention', sameTitle: false, evidence: here };
const sameCode: Reason = {
  kind: 'same_identifier',
  identifier: 'ERR_42',
  evidence: here,
  targetEvidence: there,
};

/** 節「対処」（heading が null ならノート全体）を求めた応答 */
const connections = (
  found: Partial<Pick<NoteConnections, 'typedRelations' | 'relations' | 'suggestions'>>,
  heading: NoteConnections['source']['heading'] = here.heading,
): NoteConnections => ({
  source: {
    id: source,
    title: '手順書',
    url: `https://kb.example/notes/${source}`,
    revision: 3,
    heading,
  },
  relations: [],
  typedRelations: [],
  suggestions: [],
  truncated: false,
  ...found,
});

const labels = (found: NoteConnections, words = t) =>
  connectionGroups(found, words).flatMap((group) =>
    group.items.flatMap((item) => item.reasons.map((reason) => reason.label)),
  );

const otherSection = `/notes/${other}?revision=4&heading=${encodeURIComponent('原因')}`;

describe('connectionGroups', () => {
  it('種類のある関係は最初に並べ、向きごとに言い分け、条件と両方の根拠を添える。同じ相手は 1 件にまとめる', () => {
    const typed = (
      direction: 'outgoing' | 'incoming',
      kind: NoteConnections['typedRelations'][number]['kind'],
      condition: string | null = null,
    ) => ({
      id: `${direction}-${kind}`,
      kind,
      direction,
      condition,
      note,
      sourceEvidence: direction === 'outgoing' ? here : there,
      targetEvidence: direction === 'outgoing' ? there : here,
    });
    const typedRelations = (['incoming', 'outgoing'] as const).flatMap((direction) =>
      (['exception_to', 'supplements', 'depends_on', 'resolves'] as const).map((kind) =>
        typed(direction, kind),
      ),
    );
    expect(labels(connections({ typedRelations }))).toEqual([
      'この節の例外',
      'この節の補足',
      'この節を前提とする内容',
      'この節の問題への対策',
      'この節が例外になる内容',
      'この節が補足する内容',
      'この節の前提',
      'この節が対策になる問題',
    ]);
    const groups = connectionGroups(
      connections({
        typedRelations: [typed('incoming', 'exception_to', '共有ブランチのとき')],
        relations: [outgoing],
      }),
      t,
    );
    expect(groups.map(({ kind }) => kind)).toEqual(['typed', 'outgoing']);
    expect(groups[0]?.items).toEqual([
      {
        note,
        href: otherSection,
        reasons: [
          {
            label: 'この節の例外：共有ブランチのとき',
            evidence: [
              { where: null, link: null, text: here.text },
              {
                where: '相手のノートの「原因」',
                link: { kind: 'note', href: otherSection },
                text: there.text,
              },
            ],
            receivedId: 'incoming-exception_to',
          },
        ],
      },
    ]);
  });

  it('この節から書いたリンク、候補、このノートへのリンクの順に分け、ない組は出さない', () => {
    const titles = (found: NoteConnections) =>
      connectionGroups(found, t).map((group) => group.kind);
    expect(
      titles(
        connections({
          relations: [outgoing, incoming],
          suggestions: [{ note, sharedTags: [], reasons: [mention] }],
        }),
      ),
    ).toEqual(['outgoing', 'suggested', 'incoming']);
    expect(titles(connections({ relations: [incoming] }))).toEqual(['incoming']);
    expect(titles(connections({}))).toEqual([]);
  });

  it('リンクは、節から・記事から・節が不明・記事へ、を言い分ける', () => {
    expect(labels(connections({ relations: [outgoing] }))).toEqual(['この節からリンク']);
    expect(labels(connections({ relations: [{ ...outgoing, scope: 'note' }] }, null))).toEqual([
      'このノートからリンク',
    ]);
    expect(
      labels(connections({ relations: [{ ...outgoing, scope: 'note', evidence: null }] })),
    ).toEqual(['このノートからリンク（どの節かは不明）']);
    expect(labels(connections({ relations: [incoming] }))).toEqual(['このノートへのリンク']);
  });

  it('候補は、題への言及と同じコードを言い分け、断定しない', () => {
    expect(
      labels(
        connections({ suggestions: [{ note, sharedTags: [], reasons: [mention, sameCode] }] }),
      ),
    ).toEqual(['この節でタイトルに言及', '同じコード ERR_42（同じシステムとは限りません）']);
    expect(
      labels(
        connections({
          suggestions: [{ note, sharedTags: [], reasons: [{ ...mention, sameTitle: true }] }],
        }),
      ),
    ).toEqual(['この節でタイトルに言及（同じタイトルのノートがほかにもあります）']);
    expect(
      labels(connections({ suggestions: [{ note, sharedTags: [], reasons: [mention] }] }, null)),
    ).toEqual(['このノートでタイトルに言及']);
  });

  it('同じコードの候補は、共通のタグがあればすべて示す', () => {
    const suggestions = [{ note, sharedTags: ['画像変換', 'CLI'], reasons: [sameCode] }];
    expect(labels(connections({ suggestions }))).toEqual([
      '同じコード ERR_42（共通のタグ「画像変換」「CLI」）',
    ]);
    expect(labels(connections({ suggestions }), wordsIn('Connections', 'en'))).toEqual([
      'Same code ERR_42 (shared tags: “画像変換” “CLI”)',
    ]);
  });

  it.each([
    { sharedTags: ['画像変換'], first: '同じコード ERR_42（共通のタグ「画像変換」）' },
    { sharedTags: [], first: '同じコード ERR_42（同じシステムとは限りません）' },
  ])(
    '同じコードが 2 つある候補でも、共通のタグ（$sharedTags）のことは 1 度だけ言う',
    ({ sharedTags, first }) => {
      const reasons = [mention, sameCode, { ...sameCode, identifier: 'ERR_43' }];
      const found = connections({ suggestions: [{ note, sharedTags, reasons }] });
      expect(labels(found).slice(1)).toEqual([first, '同じコード ERR_43']);
    },
  );

  it('題は、相手の節が分かればその節へ、分からなければ記事へ移る', () => {
    const href = (found: NoteConnections) => connectionGroups(found, t)[0]?.items[0]?.href;
    expect(href(connections({ relations: [outgoing] }))).toBe(`/notes/${other}`);
    expect(href(connections({ relations: [incoming] }))).toBe(otherSection);
    expect(
      href(connections({ suggestions: [{ note, sharedTags: [], reasons: [mention, sameCode] }] })),
    ).toBe(otherSection);
    expect(
      href(
        connections({
          suggestions: [{ note, sharedTags: [], reasons: [{ ...sameCode, targetEvidence: null }] }],
        }),
      ),
    ).toBe(`/notes/${other}`);
  });

  it('いま見ている節の根拠は文だけを出し、見出しの行だけの根拠は出さない', () => {
    const evidence = (reason: Reason) =>
      connectionGroups(
        connections({ suggestions: [{ note, sharedTags: [], reasons: [reason] }] }),
        t,
      )[0]?.items[0]?.reasons[0]?.evidence;
    expect(evidence(mention)).toEqual([{ where: null, link: null, text: here.text }]);
    expect(evidence({ ...mention, evidence: { ...here, text: '## 対処' } })).toEqual([]);
  });

  it('根拠は、このノートの節と相手の節を分けて、文と一緒に出す', () => {
    const [group] = connectionGroups(
      connections({ suggestions: [{ note, sharedTags: [], reasons: [sameCode] }] }, null),
      t,
    );
    expect(group?.items[0]?.reasons[0]?.evidence).toEqual([
      { where: 'このノートの「対処」', link: { kind: 'here', anchor: '対処' }, text: here.text },
      {
        where: '相手のノートの「原因」',
        link: { kind: 'note', href: otherSection },
        text: there.text,
      },
    ]);
  });

  it('見出しより前の根拠は節へのリンクを付けず、文もなければ出さない', () => {
    const evidence = (found: Relation) =>
      connectionGroups(connections({ relations: [found] }), t)[0]?.items[0]?.reasons[0]?.evidence;
    expect(evidence({ ...outgoing, evidence: { ...here, heading: null } })).toEqual([
      { where: 'このノート', link: null, text: here.text },
    ]);
    expect(evidence({ ...outgoing, evidence: { ...here, heading: null, text: '' } })).toEqual([]);
    expect(evidence({ ...outgoing, evidence: null })).toEqual([]);
  });
});
