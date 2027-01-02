import { expect, it, vi } from 'vitest';
import { wordsIn } from '../i18n/testing';

vi.mock('server-only', () => ({}));
vi.mock('../lib/api-server', async (original) => ({
  ...(await original<typeof import('../lib/api-server')>()),
  serverApi: async () => ({
    users: { get: async ({ handle }: { handle: string }) => ({ handle, displayName: handle }) },
    tags: { list: async () => ({ tags: [] }) },
  }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
}));

import { generateMetadata as tagMetadata } from './tags/[tag]/page';
import { generateMetadata as userMetadata } from './users/[handle]/page';

// Next.js は、ページの中身にはエンコードのままの値を、generateMetadata には復号した値を渡す
it.each(['100%達成', '50%off', '%', '%2f'])(
  '% を含むパスの値「%s」を、そのまま題に出す',
  async (value) => {
    expect(await tagMetadata({ params: Promise.resolve({ tag: value }) })).toEqual({
      title: `タグ「${value}」のノート`,
    });
    expect(await userMetadata({ params: Promise.resolve({ handle: value }) })).toEqual({
      title: value,
    });
  },
);
