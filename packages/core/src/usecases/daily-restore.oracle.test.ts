import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft } from '../domain/note.js';
import type { NoteForUpdate, NoteRepository } from '../ports/index.js';
import { purgeNote, restoreNote } from './notes.js';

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
      '本人が確認した世代を復元するときだけ元の日付への再登録を選べる。別人、日付の取り違え、登録済みの場合は同日のメモを変更しない。',
    authority: 'Issue #349 P03、#461',
    limits:
      '本人と別人、移し直しの有無、ゴミ箱内外、日付の有無と相違、他のメモとの競合。書き込みの排他は実DBで照合。',
  },
  histories: variants.flatMap((v) =>
    Array.from({ length: 16 }, (_, mask) => ({
      ...v,
      owner: !!(mask & 1),
      trashed: !!(mask & 2),
      stale: !!(mask & 8),
      busy: !!(mask & 4),
    })),
  ),
  label: ({ date, request, owner, trashed, busy, stale }) =>
    [date, request, owner, trashed, busy, stale].join('/'),
  model: ({ owner, allowed, trashed, request, busy, stale }) => {
    if (!owner) return ['not_found', null];
    if (stale) return ['trash_changed', null];
    if (!allowed) return ['daily_conflict', null];
    if (!trashed) return ['restored', null];
    if (request && busy) return ['daily_conflict', day];
    return ['restored', request ?? '通常'];
  },
  driver: async ({ date, request, owner, trashed, busy, stale }, observe) => {
    let requested: string | null = null;
    const current = {
      ownerId: 'owner',
      sessionGeneration: 1,
      trashGeneration: stale ? 2 : 1,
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
      relations: [],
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
        1,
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
      name: '別の画面で戻して再び移した原稿を復元する',
      history: { enumerated: '2028-02-29//true/true/false/true' },
      law: '結果と登録日',
      corrupt: () => [{ checkpoint: '復元', value: ['restored', '通常'] }],
    },

    {
      name: '指定していないのに日付を登録する',
      history: { enumerated: '2028-02-29//true/true/false/false' },
      law: '結果と登録日',
      corrupt: () => [{ checkpoint: '復元', value: ['restored', day] }],
    },
  ],
});

oracleProperty({
  id: 'trash-purge',
  owns: ['src/usecases/notes.ts#purgeNote'],
  law: {
    statement: '本人が確認した世代だけを完全に消し、そのノートだけの削除を記録する。',
    authority: 'Issue #461',
    limits: '移行時の世代0と移動を2回まで。ロック後の再照合は保存先の共通検査で確かめる。',
  },
  histories: [0, 1, 2].flatMap((generation) =>
    [true, false].flatMap((owner) =>
      (['そのまま', '移し直し', '復元済み'] as const).map((state) => ({
        generation,
        owner,
        state,
      })),
    ),
  ),
  label: ({ generation, owner, state }) => [generation, owner, state].join('/'),
  model: ({ owner, state }) => {
    if (!owner || state === '復元済み') return [false, []];
    if (state === '移し直し') return ['conflict', []];
    return [true, [{ type: 'note.purged', noteId: 'note' }]];
  },
  driver: async ({ generation, owner, state }, observe) => {
    const events: unknown[] = [];
    const notes = {
      purgeTrashedNote: async (id, user, record, seen) => {
        if (id !== 'note' || user !== 'owner' || state === '復元済み') return false;
        if (seen !== generation + Number(state === '移し直し')) return 'conflict';
        events.push(...record(id));
        return true;
      },
    } satisfies Pick<NoteRepository, 'purgeTrashedNote'>;
    try {
      const result = await purgeNote(
        { notes: notes as NoteRepository },
        { kind: 'session', role: 'member', userId: owner ? 'owner' : 'other' },
        'note',
        generation,
      );
      observe('削除', [result, events]);
    } catch (e) {
      observe('削除', String(e));
    }
  },
  check: (_, trace, expected) => differs('削除', '結果と通知', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '古い確認で消す',
      history: { enumerated: '0/true/移し直し' },
      law: '結果と通知',
      corrupt: () => [
        { checkpoint: '削除', value: [true, [{ type: 'note.purged', noteId: 'note' }]] },
      ],
    },
  ],
});
