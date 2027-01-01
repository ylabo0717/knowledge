import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteRepository } from '../ports/index.js';
import { hiddenRelations, hideRelation } from './relations.js';

const OWNER = '持ち主';
const WHO = [OWNER, 'ほかの人'] as const;
/** 起点の持ち主から見た関係。付けられたものだけを外せる */
const TARGETS = ['付けられた', '付けた', 'ない'] as const;
interface Step {
  who: (typeof WHO)[number];
  target: (typeof TARGETS)[number];
  hidden: boolean;
}

const STEPS: Step[] = WHO.flatMap((who) =>
  TARGETS.flatMap((target) => [true, false].map((hidden) => ({ who, target, hidden }))),
);
const sequences = (length: number): Step[][] =>
  length === 0 ? [[]] : sequences(length - 1).flatMap((s) => STEPS.map((next) => [...s, next]));
const label = (steps: Step[]) =>
  steps.map((s) => `${s.who}が${s.target}関係を${s.hidden ? '外す' : '戻す'}`).join('→');

oracleProperty({
  id: 'hide-relation',
  owns: ['src/usecases/relations.ts#hideRelation', 'src/usecases/relations.ts#hiddenRelations'],
  law: {
    statement:
      'ほかのノートが付けた関係を外せるのは、付けられたノートの持ち主だけ。自分が付けた関係と、ない関係は外せない。何度送っても、最後に送った状態になり、返す状態は確定した状態と同じ。外したままのものは、あとから戻せるように持ち主にだけ挙げる。',
    authority: 'issue #247 の設計（相手の持ち主は、自分のノートから外せる）',
    limits: '保存と持ち主の照合は、接続口の共通テストで確かめる。',
  },
  histories: [1, 2, 3].flatMap(sequences),
  label,
  model: (steps) => {
    const hidden = new Set<string>();
    return steps.map(({ who, target, hidden: wanted }) => {
      const allowed = who === OWNER && (!wanted || target === '付けられた');
      if (allowed) hidden[wanted ? 'add' : 'delete'](target);
      const left = [...hidden];
      return {
        result: allowed ? { hidden: wanted } : null,
        hidden: left,
        listed: { 持ち主: left, ほかの人: [] },
      };
    });
  },
  driver: async (steps, observe) => {
    const hidden = new Set<string>();
    const notes = {
      listRelations: async () =>
        (['付けられた', '付けた'] as const).map((id) => ({
          direction: id === '付けられた' ? 'incoming' : 'outgoing',
          relation: { id },
          hidden: hidden.has(id),
        })),
      setRelationHidden: async (_: string, ownerId: string, id: string, wanted: boolean) => {
        if (ownerId !== OWNER) return false;
        hidden[wanted ? 'add' : 'delete'](id);
        return true;
      },
    } as unknown as NoteRepository;
    try {
      for (const { who, target, hidden: wanted } of steps) {
        const viewer = { kind: 'session', role: 'member', userId: who } as const;
        const result = await hideRelation({ notes }, viewer, '起点', target, wanted);
        const listedTo = async (userId: string) =>
          (
            await hiddenRelations(
              { notes },
              { ...viewer, userId },
              { id: '起点', ownerId: OWNER, deletedAt: null },
            )
          ).map(({ relation }) => relation.id);
        observe('結果', {
          result,
          hidden: [...hidden],
          listed: { 持ち主: await listedTo(OWNER), ほかの人: await listedTo('ほかの人') },
        });
      }
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs(
      '結果',
      '持ち主だけが付けられた関係を外す',
      trace.map((o) => o.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '外せない関係を外したと答える',
      history: { enumerated: '持ち主がない関係を外す' },
      law: '持ち主だけが付けられた関係を外す',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), result: { hidden: true } } })),
    },
  ],
});
