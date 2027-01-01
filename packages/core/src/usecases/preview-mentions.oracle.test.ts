import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft, Viewer } from '../domain/note.js';
import { previewMarkdown } from './notes.js';

const person = (handle: string) => ({
  userId: `u-${handle}`,
  handle,
  displayName: `${handle}さん`,
});
/** 有効な人。retired はいないか無効な人 */
const ACTIVE = ['sato', 'me', 'bob'].map(person);
const HANDLES = ['sato', 'me', 'bob', 'retired'];

/** だれが、どのノートの本文を見ているか。まだ作っていないノートは、作った人が持ち主になる */
const SOURCES = ['作る前', '自分のノート', '共同編集するノート', '読めないノート'] as const;

/** 呼ぶ人の選び方と順番をすべて並べる。0 人から 3 人まで、同じ人を 2 度呼ぶものも入る */
const calls: string[][] = [[]];
for (let from = 0, length = 1; length <= 3; length++) {
  const upTo = calls.length;
  for (; from < upTo; from++)
    for (const handle of HANDLES) calls.push([...(calls[from] ?? []), handle]);
}

oracleProperty({
  id: 'preview-mentions',
  owns: ['src/usecases/notes.ts#previewMarkdown'],
  law: {
    statement:
      '本文で呼んだ有効な人を、呼んだ順に 1 人 1 回ずつ返す。いつでも読める持ち主は入れない。共同編集者が書いているノートでは、書いている人ではなく持ち主を除く。変換は見ている人の分として頼み、変換しきれなければ、そのことを返す。',
    authority:
      'issue #531 の完了条件（読めない人だけを知らせ、読める人だけを呼んだノートでは何も出さない）',
    limits:
      '4 人から 3 回まで呼ぶ並びと、ノートとの関係 4 通り。本文から @ユーザー名 を読む決まりは packages/markdown のテストで確かめる。',
  },
  histories: [
    ...SOURCES.flatMap((source) => calls.map((called) => ({ source, called, tooComplex: false }))),
    { source: '自分のノート' as const, called: ['bob'], tooComplex: true },
  ],
  label: ({ source, called, tooComplex }) =>
    `${source}・${called.join('と')}${tooComplex ? '・変換しきれない' : ''}`,
  model: ({ source, called, tooComplex }) => {
    if (tooComplex) return { kind: 'too_complex' };
    const owner = source === '共同編集するノート' ? 'sato' : 'me';
    const mentions = [...new Set(called)]
      .filter((handle) => handle !== 'retired' && handle !== owner)
      .map((handle) => ({
        id: `u-${handle}`,
        handle,
        displayName: `${handle}さん`,
        disabled: false,
      }));
    return { kind: 'rendered', html: '頼んだ人: u-me', mentions };
  },
  driver: async ({ source, called, tooComplex }, observe) => {
    const draft = {
      id: 'n-1',
      ownerId: source === '自分のノート' ? 'u-me' : 'u-sato',
      coEditors: source === '共同編集するノート' ? [{ id: 'u-me' }] : [],
      readers: [],
      visibility: 'restricted',
      deletedAt: null,
    } as unknown as NoteDraft;
    const deps = {
      notes: { findDraft: async () => draft, resolveLinks: async () => [] },
      users: {
        // 並びは決めない約束なので、呼んだ順と違う順で返す
        findActiveByHandles: async (handles: string[]) =>
          ACTIVE.filter(({ handle }) => handles.includes(handle)),
      },
      attachments: { findUploaded: async () => [] },
      markdown: {
        // 変換は、本文より多めに人を探すことがある（コードの中やメールアドレスの @）
        render: async (
          _: string,
          resolve: { requestedBy: string; mentions: (handles: string[]) => Promise<typeof ACTIVE> },
        ) => {
          const found = called.length === 0 ? [] : await resolve.mentions(HANDLES);
          if (tooComplex) return null;
          return {
            html: `頼んだ人: ${resolve.requestedBy}`,
            mentions: [...new Set(called)].flatMap((handle) =>
              found
                .filter((user) => user.handle === handle)
                .map(({ userId }) => ({ userId, sentence: '' })),
            ),
          };
        },
      },
    } as unknown as Parameters<typeof previewMarkdown>[0];
    const viewer = { kind: 'session', userId: 'u-me', role: 'member' } as Viewer;
    const result = await previewMarkdown(deps, viewer, '本文', {
      ...(source === '作る前' ? {} : { sourceId: 'n-1' }),
    }).catch((error: unknown) => String(error));
    observe('呼んだ人', result);
  },
  check: (_, trace, expected) =>
    differs('呼んだ人', '持ち主のほかの有効な人', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '共同編集者に、持ち主を読めない人の候補として返す',
      history: { enumerated: '共同編集するノート・sato' },
      law: '持ち主のほかの有効な人',
      corrupt: () => [
        {
          checkpoint: '呼んだ人',
          value: {
            kind: 'rendered',
            html: '頼んだ人: u-me',
            mentions: [{ id: 'u-sato', handle: 'sato', displayName: 'satoさん', disabled: false }],
          },
        },
      ],
    },
  ],
});
