import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft } from '../domain/note.js';
import type { NoteForUpdate, NoteRepository } from '../ports/index.js';
import { restoreNote } from './notes.js';

const day = '2028-02-29';
const now = new Date('2028-02-29T11:00:00Z');
const variants = [
  { date: undefined, request: undefined, allowed: true },
  { date: day, request: undefined, allowed: true },
  { date: day, request: day, allowed: true },
  { date: undefined, request: day, allowed: false },
  { date: '2028-02-28', request: day, allowed: false },
];

oracleProperty({
  id: 'daily-restore',
  owns: ['src/usecases/notes.ts#restoreNote'],
  law: {
    statement:
      '本人が復元するときだけ元の日付への再登録を選べる。別人、日付の取り違え、登録済みの場合は同日のメモを変更しない。',
    authority: 'Issue #349 P03',
    limits:
      '本人と別人、ゴミ箱内外、日付の有無と相違、他のメモとの競合。書き込みの排他は実DBで照合。',
  },
  histories: variants.flatMap((v) =>
    Array.from({ length: 8 }, (_, mask) => ({
      ...v,
      owner: !!(mask & 1),
      trashed: !!(mask & 2),
      busy: !!(mask & 4),
    })),
  ),
  label: ({ date, request, owner, trashed, busy }) =>
    [date, request, owner, trashed, busy].join('/'),
  model: ({ owner, allowed, trashed, request, busy }) => {
    if (!owner) return ['not_found', null];
    if (!allowed) return ['daily_conflict', null];
    if (!trashed) return ['restored', null];
    if (request && busy) return ['daily_conflict', day];
    return ['restored', request ?? '通常'];
  },
  driver: async ({ date, request, owner, trashed, busy }, observe) => {
    let requested: string | null = null;
    const current = {
      ownerId: 'owner',
      deletedAt: trashed ? now : null,
      dailyDate: date,
      visibility: 'public',
      readers: [],
      coEditors: [],
      version: 1,
      title: '訪問',
      tags: [],
      emoji: null,
      aiGenerated: false,
      body: '原稿',
      session: null,
      latestRevision: null,
      publishedRevision: null,
      sharedRevision: null,
      lastFeedAt: null,
    } satisfies NoteForUpdate;
    const notes = {
      changeAccess: async (_id, decide) => {
        const decision = decide(current);
        if (decision.kind === 'write') {
          requested = decision.change.restoreDailyDate ?? '通常';
          if (decision.change.restoreDailyDate && busy)
            return { decision: { kind: 'target_changed' }, draft: null };
        }
        return { decision, draft: { id: 'note' } as NoteDraft };
      },
    } satisfies Pick<NoteRepository, 'changeAccess'>;
    try {
      const result = await restoreNote(
        { notes: notes as NoteRepository, clock: { now: () => now } },
        { kind: 'session', role: 'member', userId: owner ? 'owner' : 'other' },
        'note',
        request,
      );
      observe('復元', [result.kind, requested]);
    } catch (e) {
      observe('復元', String(e));
    }
  },
  check: (_, trace, expected) => differs('復元', '結果と登録日', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '指定していないのに日付を登録する',
      history: { enumerated: '2028-02-29//true/true/false' },
      law: '結果と登録日',
      corrupt: () => [{ checkpoint: '復元', value: ['restored', day] }],
    },
  ],
});
