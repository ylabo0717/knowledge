import { expect, it } from 'vitest';
import type { ObjectStorage } from '../ports/index.js';
import { readLinkPages } from './link-cards.js';

/** urls を読む時刻の来たページとして持つ保存先と、読んだ順 */
function setup(urls: string[]) {
  let due = urls;
  const read: string[] = [];
  const stopping = { aborted: false };
  return {
    read,
    stopping,
    deps: {
      linkCards: {
        listDue: async (_now: Date, limit: number) =>
          due.slice(0, limit).map((url) => ({ url, attempts: 0 })),
        recordRead: async (url: string) => {
          due = due.filter((u) => u !== url);
          return true;
        },
        recordFailed: async () => {},
      },
      reader: {
        read: async (url: string) => {
          read.push(url);
          return { kind: 'page', title: '題', description: null, image: null } as const;
        },
      },
      storage: {} as ObjectStorage,
      storageCleanups: {
        reserve: async () => {},
        claimDue: async () => null,
        release: async () => {},
      },
      ids: { newId: () => 'i-1' },
      clock: { now: () => new Date('2027-01-01T10:00:00+09:00') },
      stopping,
    },
  };
}
const urls = Array.from({ length: 12 }, (_, i) => `https://a.example.com/${i}`);

it('1 回の取り出しに収まらない数でも、尽きるまで読む', async () => {
  const s = setup(urls);
  expect(await readLinkPages(s.deps)).toEqual({ read: 12, failed: [] });
  expect(s.read).toEqual(urls);
});

it('止めるよう頼まれたら、読み始めたものを終えてやめる', async () => {
  const s = setup(urls);
  const { reader } = s.deps;
  s.deps.reader = {
    read: async (url) => {
      s.stopping.aborted = true;
      return reader.read(url);
    },
  };
  expect(await readLinkPages(s.deps)).toEqual({ read: 5, failed: [] });
});
