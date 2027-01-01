import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft } from './note.js';
import { widensAudience } from './note.js';

/** だれに見せているか。readers と coEditors は 1 文字ずつが 1 人 */
interface Audience {
  visibility: 'public' | 'restricted' | 'private';
  readers: string;
  coEditors: string;
  trashed: boolean;
}

const PICKS = ['', 'a', 'b', 'ab'];
/** 非公開のノートには、読める人も共同編集者もいない */
const shared: Omit<Audience, 'trashed'>[] = [
  { visibility: 'private', readers: '', coEditors: '' },
  { visibility: 'public', readers: '', coEditors: '' },
  { visibility: 'public', readers: '', coEditors: 'a' },
  ...PICKS.flatMap((readers) =>
    PICKS.map((coEditors) => ({ visibility: 'restricted' as const, readers, coEditors })),
  ),
];
const audiences: Audience[] = shared.flatMap((audience) =>
  [false, true].map((trashed) => ({ ...audience, trashed })),
);

/** 持ち主のほかに読める人。z は、だれも名指ししていない人 */
const canSee = ({ visibility, readers, coEditors, trashed }: Audience): string[] => {
  if (trashed || visibility === 'private') return [];
  return visibility === 'public' ? ['a', 'b', 'z'] : [...readers, ...coEditors];
};
const people = (names: string) =>
  [...names].map((id) => ({ id, handle: id, displayName: id, disabled: false }));
const labelOf = ({ visibility, readers, coEditors, trashed }: Audience) =>
  `${visibility}(読む:${readers} 書く:${coEditors})${trashed ? ' ゴミ箱' : ''}`;

const LAW = '新しく読める人がいるときだけ true';
oracleProperty({
  id: 'audience-widens',
  owns: ['src/domain/note.ts#widensAudience'],
  law: {
    statement:
      '公開範囲・読める人・共同編集者・ゴミ箱をどう変えても、それまで読めず、変えたあとに読める人が 1 人でもいるときだけ、読める人が増えたとみなす。全員が読めるノートの共同編集者を変えるだけ、読める人を外すだけでは増えない。',
    authority:
      'issue #540 の完了条件（使い始める前のノートが、読めるようになっていないのに未読へ入らない）',
    limits: '名指しする人は 2 人まで。',
  },
  histories: audiences.flatMap((before) => audiences.map((after) => ({ before, after }))),
  label: ({ before, after }) => `${labelOf(before)} → ${labelOf(after)}`,
  model: ({ before, after }) => {
    const could = canSee(before);
    return canSee(after).some((person) => !could.includes(person));
  },
  driver: ({ before, after }, observe) => {
    const current = {
      ownerId: 'owner',
      visibility: before.visibility,
      readers: people(before.readers),
      coEditors: people(before.coEditors),
      deletedAt: before.trashed ? new Date(0) : null,
    } satisfies Partial<NoteDraft>;
    observe(
      '結果',
      widensAudience(current, {
        visibility: after.visibility,
        readerIds: [...after.readers],
        coEditorIds: [...after.coEditors],
        trash: after.trashed ? {} : null,
      }),
    );
  },
  check: (_, trace, want) => differs('結果', LAW, trace[0]?.value, want) ?? pass,
  calibrations: [
    {
      name: '全員が読めるノートに共同編集者を足しただけで、増えたとみなす',
      history: { enumerated: 'public(読む: 書く:) → public(読む: 書く:a)' },
      law: LAW,
      corrupt: () => [{ checkpoint: '結果', value: true }],
    },
  ],
});
