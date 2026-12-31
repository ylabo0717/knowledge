import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Note, Viewer } from '../domain/note.js';
import { peekNoteAsAdmin, readNoteAsAdmin } from './admin.js';

const now = new Date('2026-12-31T00:00:00Z');
const viewers = {
  管理者のログイン: { kind: 'session', userId: 'u-me', role: 'admin' },
  一般の人のログイン: { kind: 'session', userId: 'u-me', role: 'member' },
  管理者のトークン: { kind: 'token', userId: 'u-me', tokenId: 't', scopes: ['notes:write'] },
} as const satisfies Record<string, unknown>;

const histories: {
  viewer: keyof typeof viewers;
  visibility: Note['visibility'];
  /** 見る人とノートの関係 */
  relation: '持ち主' | '指定された人' | '共同編集者' | '他人';
  trashed: boolean;
  exists: boolean;
}[] = [];
for (const viewer of Object.keys(viewers) as (keyof typeof viewers)[]) {
  for (const visibility of ['public', 'restricted', 'private'] as const) {
    for (const relation of ['持ち主', '指定された人', '共同編集者', '他人'] as const) {
      for (const trashed of [false, true]) {
        for (const exists of [false, true]) {
          histories.push({ viewer, visibility, relation, trashed, exists });
        }
      }
    }
  }
}

oracleProperty({
  id: 'admin-note-peek',
  owns: ['src/usecases/admin.ts#peekNoteAsAdmin'],
  law: {
    statement:
      '管理者として読む前の確認で見せるのは、読めるノートだけ。読むと監査ログに残るノートは題を見せず、残らないノートは題も見せる。確認だけでは監査ログに残さない。',
    authority:
      'admin.ts の readNoteAsAdmin のコメント（ほかの人の非公開ノートか、自分が指定されていないノートを読んだら、返す前に監査ログに残す）',
    limits: '見る人が確認と実行の間に管理者でなくなる場合は、API のテストで確かめる。',
  },
  histories,
  label: ({ viewer, visibility, relation, trashed, exists }) =>
    `${viewer}・${visibility}・${relation}・ゴミ箱${trashed}・ある${exists}`,
  model: ({ viewer, visibility, relation, trashed, exists }) => {
    if (viewer !== '管理者のログイン' || trashed || !exists) return { shown: null, records: false };
    const mine =
      visibility === 'public' ||
      relation === '持ち主' ||
      (visibility === 'restricted' && relation !== '他人');
    const owner = { id: relation === '持ち主' ? 'u-me' : 'u-other' };
    return { shown: { number: 7, owner, revision: 1, title: mine ? '題' : null }, records: !mine };
  },
  driver: async (history, observe) => {
    const { deps, viewer, audits } = setup(history);
    const shown = await peekNoteAsAdmin(deps, viewer, 'n-1').catch((error: unknown) =>
      String(error),
    );
    if (audits.length > 0) throw new Error('確認しただけで監査ログに残った');
    // 続けて実際に読み、題を隠したノートだけが監査ログに残ることを確かめる
    await readNoteAsAdmin(deps, viewer, 'n-1');
    observe('確認', { shown, records: audits.length > 0 });
  },
  check: (_, trace, expected) =>
    differs('確認', '記録なしに題を見せない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'ほかの人の非公開ノートの題を見せる',
      history: { enumerated: '管理者のログイン・private・他人・ゴミ箱false・あるtrue' },
      law: '記録なしに題を見せない',
      corrupt: () => [
        {
          checkpoint: '確認',
          value: {
            shown: { number: 7, owner: { id: 'u-other' }, revision: 1, title: '題' },
            records: true,
          },
        },
      ],
    },
  ],
});

function setup({ viewer, visibility, relation, trashed, exists }: (typeof histories)[number]) {
  const audits: unknown[] = [];
  const note = {
    id: 'n-1',
    number: 7,
    title: '題',
    revision: 1,
    owner: { id: relation === '持ち主' ? 'u-me' : 'u-other' },
    readerIds: relation === '指定された人' ? ['u-me'] : [],
    coEditorIds: relation === '共同編集者' ? ['u-me'] : [],
    visibility,
    deletedAt: trashed ? now : null,
  } as unknown as Note;
  const deps = {
    notes: { findById: async () => (exists ? note : null) },
    auditLogs: { add: async (entry: unknown) => void audits.push(entry) },
    clock: { now: () => now },
  } as unknown as Parameters<typeof readNoteAsAdmin>[0];
  return { deps, viewer: { ...viewers[viewer] } as Viewer, audits };
}
