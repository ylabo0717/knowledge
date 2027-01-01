import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteRepository } from '../ports/index.js';
import { hideRelation, listHiddenRelations } from './relations.js';

const OWNER = '持ち主';
const WHO = [OWNER, 'ほかの人'] as const;
/** 一覧を求める人。共同編集者は下書きを読めるが、戻せないので何も見せない */
const READERS = [OWNER, '共同編集者', 'ほかの人'] as const;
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
  owns: ['src/usecases/relations.ts#hideRelation', 'src/usecases/relations.ts#listHiddenRelations'],
  law: {
    statement:
      'ほかのノートが付けた関係を外せるのは、付けられたノートの持ち主だけ。自分が付けた関係と、ない関係は外せない。何度送っても、最後に送った状態になり、返す状態は確定した状態と同じ。外したままのものは、あとから戻せるように持ち主にだけ挙げる。',
    authority: 'issue #247 の設計（相手の持ち主は、自分のノートから外せる）',
    limits:
      '保存と持ち主の照合は、接続口の共通テストで確かめる。根拠の文があるかは removed-evidence.oracle.test.ts が確かめる。',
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
        listed: [left, [], null],
      };
    });
  },
  driver: async (steps, observe) => {
    const hidden = new Set<string>();
    const notes = {
      findDraft: async (id: string) => ({
        id,
        ownerId: OWNER,
        coEditors: [{ id: '共同編集者' }],
        deletedAt: null,
      }),
      listRelations: async () =>
        (['付けられた', '付けた'] as const).map((id) => ({
          direction: id === '付けられた' ? 'incoming' : 'outgoing',
          note: { id: '相手' },
          relation: { id },
          hidden: hidden.has(id),
        })),
      findPublishedBodies: async () => [],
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
        const listed = READERS.map(async (userId) => {
          const found = await listHiddenRelations({ notes }, { ...viewer, userId }, '起点');
          return found?.map(({ relation }) => relation.id) ?? null;
        });
        observe('結果', {
          result,
          hidden: [...hidden],
          listed: await Promise.all(listed),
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
