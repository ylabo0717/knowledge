import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { ObjectStorage, UserRepository } from '../ports/index.js';
import { removeAvatar, setAvatar } from './avatars.js';

const histories = [null, 'old'].flatMap((opened) =>
  (['replace', 'remove', 'lost'] as const).flatMap((action) =>
    [true, false].map((changed) => ({ opened, action, changed })),
  ),
);
const png = Uint8Array.from([
  137,
  80,
  78,
  71,
  13,
  10,
  26,
  10,
  0,
  0,
  0,
  13,
  73,
  72,
  68,
  82,
  ...Array(21).fill(0),
  73,
  69,
  78,
  68,
  0,
  0,
  0,
  0,
]);
oracleProperty({
  id: 'avatar-confirmed',
  owns: [
    'src/usecases/avatars.ts#setAvatar',
    'src/usecases/avatars.ts#removeAvatar',
    'src/usecases/storage-cleanups.ts#putAndRegister',
  ],
  law: {
    statement:
      '確認した画像が変われば競合を通知し、置き換えに使えなかったものを回収する。登録の期限切れと区別する。',
    authority: 'Issue #484',
    limits: '画像の検証は有効な小さいPNGのみ。実際の予約の取得は接続口の共通テストで検査。',
  },
  histories,
  label: ({ opened, action, changed }) => [opened ?? 'none', action, changed].join('/'),
  model: ({ opened, action, changed }) => {
    const remove = action === 'remove';
    const lost = action === 'lost' && !changed;
    const result = changed ? 'conflict' : remove ? true : lost ? 'expired' : 'set';
    return [
      result,
      opened,
      0,
      remove ? null : 'new',
      remove ? [] : changed || lost ? ['avatars/new', 'avatars/new'] : ['avatars/new'],
    ];
  },
  driver: async ({ opened, action, changed }, observe) => {
    const reservations: string[] = [];
    let due: number | undefined;
    let expected: string | null | undefined;
    let upload: string | null | undefined;
    const users = {
      setAvatar: async (_id, id, at, base) => {
        due = at?.getTime();
        expected = base;
        upload = id;
        if (base !== (changed ? 'other' : opened)) return 'conflict';
        return action !== 'lost';
      },
    } satisfies Pick<UserRepository, 'setAvatar'>;
    const deps = {
      clock: { now: () => new Date(0) },
      users: users as UserRepository,
      ids: { newId: () => 'new' },
      storage: {
        put: async () => ({ key: 'avatars/new', size: png.length, contentType: 'image/png' }),
      } as unknown as ObjectStorage,
      storageCleanups: {
        reserve: async (key: string) => {
          reservations.push(key);
        },
        claimDue: async () => null,
        release: async () => {},
      },
    };
    let result: unknown;
    try {
      result =
        action === 'remove'
          ? await removeAvatar(deps, 'alice', opened)
          : (await setAvatar(deps, 'alice', png, png.length, opened)).kind;
    } catch (error) {
      result = String(error).includes('間に合わなかった') ? 'expired' : String(error);
    }
    observe('保存', [result, expected, due, upload, reservations]);
  },
  check: (_, trace, expected) => differs('保存', '通知と回収', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '未登録の画像を成功とする',
      history: { enumerated: 'old/replace/true' },
      law: '通知と回収',
      corrupt: () => [{ checkpoint: '保存', value: ['set', 'old', 0, 'new', ['avatars/new']] }],
    },
  ],
});
