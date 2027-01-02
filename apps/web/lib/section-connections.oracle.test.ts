// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import type { NoteConnections } from './api';
import { noteWords } from './note-display';
import { addSectionConnections } from './section-connections';

type Typed = NoteConnections['typedRelations'][number];

const HERE = '0190c3a2-1111-7000-8000-00000000000a';
const THERE = '0190c3a2-1111-7000-8000-00000000000b';
/** 節の見出しの文字。最初の見出しより前は null。2 つ目は、属性の値の中で意味を持つ字を含む */
const PLACES = [null, '手順', '復元&"確認"'] as const;
/** 題と条件に、HTML として読まれる字を入れる */
const TITLES = ['控えを取る', '<img src=x onerror=alert(1)>', ' '] as const;

interface Given {
  kind: Typed['kind'];
  direction: Typed['direction'];
  condition: string | null;
  place: (typeof PLACES)[number];
  title: string;
  outdated: boolean;
  /** 相手の根拠の節。ノートの冒頭なら null */
  target: string | null;
}

/** 見出しの下に出る 1 行 */
interface Line {
  id: string;
  text: string;
  href: string;
  /** 読む人に見えるか。上限を超えた行は、隠して書いておく */
  shown: boolean;
}

const plain: Given = {
  kind: 'exception_to',
  direction: 'incoming',
  condition: null,
  place: '手順',
  title: '控えを取る',
  outdated: false,
  target: '控え方',
};

const KINDS = ['exception_to', 'supplements', 'depends_on', 'resolves'] as const;
const each = KINDS.flatMap((kind) =>
  (['incoming', 'outgoing'] as const).flatMap((direction) =>
    PLACES.map((place): Given => ({ ...plain, kind, direction, place })),
  ),
);
const histories: Given[][] = [
  [],
  ...each.map((given) => [given]),
  // 2 件の組み合わせで、節の取り違えと並びを見る
  ...each.flatMap((a) => each.map((b) => [a, b])),
  ...TITLES.flatMap((title) =>
    [null, '<b>共有</b> & 確認'].flatMap((condition) =>
      [false, true].flatMap((outdated) =>
        [null, '控え"方"'].map((target) => [{ ...plain, title, condition, outdated, target }]),
      ),
    ),
  ),
  // 1 つの節に並べる上限の前後。出さない関係は数えない
  ...[3, 4, 5].flatMap((count) => {
    const many = Array.from({ length: count }, () => plain);
    const other: Given = { ...plain, kind: 'supplements' };
    return [many, [other, ...many], [...many, { ...plain, place: null }]];
  }),
];

const idOf = (index: number) => `r-${index}`;

function relation(given: Given, index: number): Typed {
  const evidence = (noteId: string, heading: string | null) => ({
    noteId,
    revision: 3,
    heading: heading === null ? null : { text: heading, anchor: heading },
    text: '根拠の文。',
  });
  const own = evidence(HERE, given.place);
  const other = evidence(THERE, given.target);
  const outgoing = given.direction === 'outgoing';
  return {
    id: idOf(index),
    kind: given.kind,
    direction: given.direction,
    condition: given.condition,
    note: {
      id: THERE,
      number: 2,
      title: given.title,
      author: { id: 'u1', handle: 'hanako', displayName: '<i>花子</i>', disabled: false },
      visibility: 'public',
      status: given.outdated ? 'outdated' : 'normal',
      aiGenerated: false,
      createdByType: 'human',
      lastEditedByType: 'human',
      updatedAt: '2026-12-14T01:00:00.000Z',
      url: `https://kb.example/notes/${THERE}`,
      revision: 3,
    },
    sourceEvidence: outgoing ? own : other,
    targetEvidence: outgoing ? other : own,
  };
}

const attribute = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const BODY = PLACES.map((place) =>
  place === null ? '<p>前</p>' : `<h2 id="${attribute(place)}">見出し</h2><p>本文</p>`,
).join('');

/** 描いた本文から、行をいちばん近い前の見出しごとに読む */
function linesIn(html: string): [string | null, Line[]][] {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const found = new Map<string | null, Line[]>();
  let place: string | null = null;
  let previous: Element | null = null;
  for (const element of page.body.children) {
    if (element.tagName === 'H2') place = element.id;
    if (element.matches('.section-relations')) {
      // 見出しのすぐ下か、本文のはじめにあるものだけを数える
      if (previous !== null && previous.tagName !== 'H2') throw new Error('行の場所が違う');
      found.set(
        place,
        [...element.children].map((line) => ({
          id: line.getAttribute('data-relation') ?? '',
          text: line.textContent ?? '',
          href: line.querySelector('a')?.getAttribute('href') ?? '',
          shown: !line.hasAttribute('hidden'),
        })),
      );
    }
    previous = element;
  }
  return PLACES.map((at) => [at, found.get(at) ?? []]);
}

/** 読み進める前に要る関係と、その呼び名。ほかの種類と向きは見出しの下に出さない */
const NEEDED: Partial<Record<`${Typed['direction']} ${Typed['kind']}`, string>> = {
  'incoming exception_to': '例外',
  'outgoing depends_on': '前提',
  'incoming resolves': '対策',
};

function expected(givens: readonly Given[]): [string | null, Line[]][] {
  return PLACES.map((place) => [
    place,
    givens
      .map((given, index) => ({ given, index }))
      .filter(({ given }) => given.place === place && `${given.direction} ${given.kind}` in NEEDED)
      .map(({ given, index }, order) => ({
        id: idOf(index),
        text: [
          NEEDED[`${given.direction} ${given.kind}`],
          given.condition === null ? null : `${given.condition}：`,
          given.title === ' ' ? '無題' : given.title,
          given.outdated ? '古い情報' : null,
          '<i>花子</i>',
        ]
          .filter((part) => part !== null)
          .join(' '),
        href:
          given.target === null
            ? `/notes/${THERE}`
            : `/notes/${THERE}?${new URLSearchParams({ revision: '3', heading: given.target })}`,
        shown: order < 3,
      })),
  ]);
}

const label = (givens: readonly Given[]) =>
  `${givens.length} 件: ${JSON.stringify(givens.map((given) => Object.values(given)))}`;

oracleProperty({
  id: 'section-relations',
  owns: [
    'lib/section-connections.ts#relationLines',
    'lib/section-connections.ts#relationList',
    'lib/section-connections.ts#addSectionConnections',
  ],
  law: {
    statement:
      '節の例外・前提・対策だけが、その節の見出しのすぐ下（見出しより前に付いたものは本文のはじめ）に、付けた順に並び、はじめの 3 件が見える。題・条件・名前は文字のまま出て、リンクは相手の根拠の節を指す。',
    authority: 'Issue #247、section-connections.ts の relationLines の注釈',
    limits:
      '関係は 2 件までのすべての組み合わせと、同じ節の 3〜5 件。「この節の関連」のボタンの位置は section-connections.test.ts で確かめる。',
  },
  histories,
  label,
  model: expected,
  driver: (givens, observe) => {
    const connections: NoteConnections = {
      source: {
        id: HERE,
        title: '手順書',
        url: `https://kb.example/notes/${HERE}`,
        revision: 3,
        heading: null,
      },
      typedRelations: givens.map(relation),
      relations: [],
      suggestions: [],
      truncated: false,
    };
    try {
      const words = noteWords(wordsIn('NoteWords'), 'ja', 'Asia/Tokyo');
      observe(
        '行',
        linesIn(addSectionConnections(BODY, connections, wordsIn('ConnectionButtons'), words)),
      );
    } catch (error) {
      observe('行', String(error));
    }
  },
  check: (_, trace, answer) => differs('行', '見出しの下の行', trace[0]?.value, answer) ?? pass,
  calibrations: [
    {
      name: '例外を出さない',
      history: { enumerated: label([plain]) },
      law: '見出しの下の行',
      corrupt: (trace) =>
        trace.map((seen) => ({ ...seen, value: PLACES.map((place) => [place, []]) })),
    },
    {
      name: '前提を、付けられたノートの側に出す',
      history: { enumerated: label([{ ...plain, kind: 'depends_on' }]) },
      law: '見出しの下の行',
      corrupt: (trace) => trace.map((seen) => ({ ...seen, value: expected([plain]) })),
    },
  ],
});
