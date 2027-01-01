import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteRepository } from '../ports/index.js';
import { listHiddenRelations } from './relations.js';

const OWNER = '持ち主';
const BODY = { revision: 2, headings: [], body: '根拠の文。' };
/** そのノートの公開中の版に、根拠の文があるか、書き換えてなくなったか、公開中の版を読めないか */
const BODIES = ['ある', 'ない', '読めない'] as const;
interface Given {
  own: (typeof BODIES)[number];
  others: readonly (typeof BODIES)[number][];
}

const HISTORIES: Given[] = BODIES.flatMap((own) => [
  { own, others: [] },
  ...BODIES.flatMap((a) => [{ own, others: [a] }, ...BODIES.map((b) => ({ own, others: [a, b] }))]),
]);

oracleProperty({
  id: 'removed-evidence',
  owns: ['src/usecases/relations.ts#listHiddenRelations'],
  law: {
    statement:
      '外した関係の一覧は、根拠の文がいまの公開中の版にあるかを、付けたノートと持ち主のノートに分けて伝える。なければ、戻しても読者に見えないと分かる。',
    authority:
      'issue #247 の設計（根拠の文か見出しがなくなった関係は、読者に見せず、持ち主に知らせる）',
    limits: '文の探し方は relation-place.oracle.test.ts が確かめる。',
  },
  histories: HISTORIES,
  label: ({ own, others }) => `自分 ${own}、相手 ${others.join('・') || 'なし'}`,
  model: ({ own, others }) =>
    others.map((other, i) => ({
      note: `相手${i}`,
      sourceFound: other === 'ある',
      targetFound: own === 'ある',
    })),
  driver: async ({ own, others }, observe) => {
    const bodyOf = (id: string) => (id === '起点' ? own : others[Number(id.slice(2))]);
    const place = { heading: null, evidence: '根拠の文。' };
    const notes = {
      findDraft: async (id: string) => ({ id, ownerId: OWNER, coEditors: [], deletedAt: null }),
      listRelations: async () =>
        others.map((_, i) => ({
          direction: 'incoming',
          note: { id: `相手${i}` },
          revision: 2,
          relation: { id: `r${i}`, source: place, target: place },
          hidden: true,
        })),
      findPublishedBodies: async ([id = '']: string[]) => {
        const body = bodyOf(id);
        if (body === '読めない') return [];
        return [{ ...BODY, id, body: body === 'ある' ? BODY.body : '書き換えた。' }];
      },
    } as unknown as NoteRepository;
    try {
      const viewer = { kind: 'session', role: 'member', userId: OWNER } as const;
      const listed = await listHiddenRelations({ notes }, viewer, '起点');
      observe(
        '一覧',
        listed?.map(({ note, sourceFound, targetFound }) => ({
          note: note.id,
          sourceFound,
          targetFound,
        })),
      );
    } catch (error) {
      observe('一覧', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('一覧', '根拠がなくなったと分かる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'なくなった根拠をあると答える',
      history: { enumerated: '自分 ない、相手 ある' },
      law: '根拠がなくなったと分かる',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: [{ note: '相手0', sourceFound: true, targetFound: true }],
        })),
    },
  ],
});
