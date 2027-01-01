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
const urls = Array.from({ length: 120 }, (_, i) => `https://a.example.com/${i}`);

it('1 回の取り出しに収まらない数でも、尽きるまで読む', async () => {
  const s = setup(urls);
  expect(await readLinkPages(s.deps)).toEqual({ read: 120, failed: [] });
  expect(s.read).toEqual(urls);
});

it('応答しないサイトがあっても、ほかのページは読み進める', async () => {
  const s = setup(urls);
  const { reader } = s.deps;
  let answerSlow = () => {};
  const slow = new Promise<void>((resolve) => {
    answerSlow = resolve;
  });
  s.deps.reader = {
    read: async (url) => {
      const page = await reader.read(url);
      if (url === urls[0]) await slow;
      // 1 回の取り出し（50 件）の最後まで進んだら、遅いサイトが応答する
      if (url === urls[49]) answerSlow();
      return page;
    },
  };
  expect(await readLinkPages(s.deps)).toEqual({ read: 120, failed: [] });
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
