import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { fuseRankings, type SemanticRank } from './hybrid.js';

interface Input {
  name: string;
  fulltext: string[];
  semantic: SemanticRank[];
}

// #238。各経路 50 件までの全分母を掛け合わせ、得点を同じ単位の整数で表す。
const positions = Array.from({ length: 50 }, (_, i) => i + 1);
const unit = positions.reduce((product, r) => product * BigInt(60 + r), 1n);
const points = (rank: number | null) => (rank === null ? 0n : unit / BigInt(60 + rank));

function model({ fulltext, semantic }: Input) {
  // 古いノートだけを末尾から順に動かす。元の位置から 3 件以内の新しいノートまでを先に通す。
  const ordered = semantic.filter((note) => !note.outdated).map((note) => note.noteId);
  for (const [i, note] of [...semantic.entries()].reverse()) {
    if (note.outdated) {
      const before = semantic.slice(0, i + 4).filter((other) => !other.outdated).length;
      ordered.splice(before, 0, note.noteId);
    }
  }

  // 同点は挿入順を保つ。全文の候補を先に並べ、全文にないものは意味順位の順で足す。
  const ids = new Set([...fulltext, ...ordered]);
  const ranks = [...ids].map((noteId) => ({
    noteId,
    fulltext: fulltext.indexOf(noteId) + 1 || null,
    semantic: ordered.indexOf(noteId) + 1 || null,
  }));
  const score = (rank: (typeof ranks)[number]) => points(rank.fulltext) + points(rank.semantic);
  return ranks.toSorted((a, b) => Number(score(b) - score(a)));
}

function tiedInputs() {
  const seen = new Map<bigint, [number, number][]>();
  const inputs: Input[] = [];
  for (const f of positions) {
    for (const s of positions) {
      const score = points(f) + points(s);
      const previous = seen.get(score) ?? [];
      for (const [a, b] of previous) {
        if (a === s && b === f) continue;
        const ids = (x: number, y: number, prefix: string) =>
          positions.map((r) => (r === x ? 'A' : r === y ? 'B' : prefix + r));
        inputs.push({
          name: `A(${a},${b}) B(${f},${s})`,
          fulltext: ids(a, f, 'f'),
          semantic: ids(b, s, 's').map((noteId) => ({ noteId, outdated: false })),
        });
      }
      previous.push([f, s]);
      seen.set(score, previous);
    }
  }
  return inputs;
}

const ties = tiedInputs();
it('順位を交換しただけの組を除くと、両経路で見つかる同点の組は 30 通り', () => {
  expect(ties).toHaveLength(30);
});

// Oracles のランダム実行を混ぜず、CI と replay で同じ入力を同じ順に列挙する。
const ids = fc.shuffledSubarray(positions.map(String));
const generated = fc.sample(
  fc.record({
    fulltext: ids,
    semantic: ids.chain((notes) =>
      fc
        .array(fc.boolean(), { minLength: notes.length, maxLength: notes.length })
        .map((flags) => notes.map((noteId, i) => ({ noteId, outdated: flags[i] === true }))),
    ),
  }),
  { seed: 20261229, numRuns: 100 },
);

function corruptRanks(change: (ranks: unknown[]) => unknown[]) {
  return (trace: readonly Observation[]) =>
    trace.map(({ checkpoint, value }) => {
      if (!Array.isArray(value)) throw new Error('順位が配列ではない');
      return { checkpoint, value: change(value) };
    });
}

oracleProperty({
  id: 'hybrid-rrf',
  owns: ['src/domain/hybrid.ts'],
  law: {
    statement:
      '経路ごとの順位を添えて各ノートを一度だけ返す。1/(60+順位) の和が大きい順、同点なら全文順位を優先する。',
    authority: 'hybrid.test.ts の順位統合と古いノートの扱い、#238 の同点例',
    limits: '各経路は重複なしで最大 50 件。索引の候補選択と検索の関連性は対象外。',
  },
  histories: [
    ...ties,
    ...generated.map((input, i) => ({ ...input, name: `seed 20261229 case ${i}` })),
  ],
  label: (input) => input.name,
  model,
  driver: ({ fulltext, semantic }, observe) => {
    // 有効な入力では例外も仕様違反として比較する。
    let result: unknown;
    try {
      result = fuseRankings(fulltext, semantic);
    } catch (error) {
      result = { error: String(error) };
    }
    observe('順位', result);
  },
  check: (_, trace, expected) => differs('順位', 'order', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '上位 2 件が逆転',
      history: { enumerated: 0 },
      law: 'order',
      corrupt: corruptRanks((ranks) => [ranks[1], ranks[0], ...ranks.slice(2)]),
    },
    {
      name: '1 件が欠落',
      history: { enumerated: 0 },
      law: 'order',
      corrupt: corruptRanks((ranks) => ranks.slice(1)),
    },
  ],
});
