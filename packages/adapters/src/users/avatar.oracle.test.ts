import { avatarStorageKey } from '@knowledge/core';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { MemoryUserRepository } from './memory.js';

const at = new Date('2026-12-31T00:00:00Z');
const histories = [null, 'old'].flatMap((opened) =>
  [null, 'other', ...(opened ? ['old'] : [])].flatMap((current) =>
    [null, 'next'].map((next) => ({ opened, current, next })),
  ),
);
oracleProperty({
  id: 'avatar-base',
  owns: ['src/users/memory.ts#MemoryUserRepository.setAvatar'],
  law: {
    statement:
      '確認していない画像を置き換えたり、削除の対象にしたりしない。競合した画像の回収予約は残す。',
    authority: 'Issue #484',
    limits: '同時刻の2画面。実際の同時実行はPostgreSQLで別に確認。',
  },
  histories,
  label: ({ opened, current, next }) => [opened, current, next].map((x) => x ?? 'none').join('/'),
  model: ({ opened, current, next }) => {
    const ok = opened === current;
    return [
      ok ? true : 'conflict',
      ok ? next : current,
      ok && current !== null ? avatarStorageKey(current) : null,
      !ok && next !== null,
    ];
  },
  driver: async ({ opened, current, next }, observe) => {
    try {
      const users = new MemoryUserRepository();
      const id = users.insert({ handle: 'alice', displayName: '山田' });
      const later = new Date(at.getTime() + 1000);
      if (current) {
        await users.storageCleanups.reserve(avatarStorageKey(current), later);
        await users.setAvatar(id, current, at, null);
      }
      if (next) await users.storageCleanups.reserve(avatarStorageKey(next), later);
      const result = await users.setAvatar(id, next, at, opened);
      observe('結果', [
        result,
        (await users.findById(id))?.avatarId,
        await users.storageCleanups.claimDue(at, later),
        next !== null && users.storageCleanups.take(avatarStorageKey(next)),
      ]);
    } catch (e) {
      observe('結果', String(e));
    }
  },
  check: (_, trace, expected) => differs('結果', '画像と予約', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '別の画面で替えた画像を消す',
      history: { enumerated: 'old/other/none' },
      law: '画像と予約',
      corrupt: () => [{ checkpoint: '結果', value: [true, null, 'avatars/other', false] }],
    },
  ],
});
