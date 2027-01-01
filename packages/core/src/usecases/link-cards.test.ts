import { expect, it } from 'vitest';
import type { LinkPageResult, ObjectStorage } from '../ports/index.js';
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
      siteSettings: { get: async () => null, update: async () => false },
      linkCards: {
        listDue: async (_now: Date, limit: number) =>
          due.slice(0, limit).map((url) => ({ url, attempts: 0 })),
        recordRead: async (url: string) => {
          due = due.filter((u) => u !== url);
          return true;
        },
        recordFailed: async (url: string) => {
          due = due.filter((u) => u !== url);
        },
      },
      reader: {
        read: async (url: string): Promise<LinkPageResult> => {
          read.push(url);
          return { kind: 'page', title: '題', description: null, image: null };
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

it('応答しないサイトは、その回の残りのページを読みに行かない。ほかのサイトは読む', async () => {
  const silent = urls.map((url) => url.replace('a.example', 'silent.example'));
  const s = setup([...silent, ...urls]);
  const { reader } = s.deps;
  s.deps.reader = {
    read: async (url) => {
      const page = await reader.read(url);
      return url.includes('silent') ? { kind: 'failed', reason: 'TIMEOUT' } : page;
    },
  };
  const { read, failed } = await readLinkPages(s.deps);
  expect([read, failed.length]).toEqual([120, 120]);
  // 並べて読み始めた 5 件だけ
  expect(s.read.filter((url) => url.includes('silent'))).toHaveLength(5);
});

it('失敗を記録することもできなければ、読み始めたものを終えてから投げる', async () => {
  const s = setup(urls);
  const lost = new Error('接続が切れた');
  let reading = 0;
  const { reader } = s.deps;
  s.deps.reader = {
    read: async (url) => {
      reading++;
      const page = await reader.read(url);
      reading--;
      return page;
    },
  };
  s.deps.linkCards.recordRead = async () => Promise.reject(lost);
  s.deps.linkCards.recordFailed = async () => Promise.reject(lost);
  await expect(readLinkPages(s.deps)).rejects.toBe(lost);
  expect([s.read.length, reading]).toEqual([5, 0]);
});

it('保存するときに渡すのは、ページを読み始めた時刻や読み終えた時刻ではなく、取り出した時刻', async () => {
  const [found, missing] = ['https://a.example.com/', 'https://b.example.com/'] as const;
  const s = setup([found, missing]);
  let now = new Date('2027-01-01T10:00:00+09:00');
  const listedAt: Record<string, Date> = {};
  const { linkCards, reader } = s.deps;
  const deps = {
    ...s.deps,
    clock: { now: () => now },
    // 取り出してから読み始めるまでにも、時刻は進む
    siteSettings: {
      ...s.deps.siteSettings,
      get: async () => {
        now = new Date(now.getTime() + 1000);
        return null;
      },
    },
    reader: {
      read: async (url: string): Promise<LinkPageResult> => {
        const page = await reader.read(url);
        now = new Date(now.getTime() + 9000);
        return url === missing ? { kind: 'failed', reason: 'HTTP_404' } : page;
      },
    },
    linkCards: {
      ...linkCards,
      recordRead: async (url: string, _content: unknown, at: { listedAt: Date }) => {
        listedAt[url] = at.listedAt;
        return linkCards.recordRead(url);
      },
      recordFailed: async (url: string, _retry: unknown, at: Date) => {
        listedAt[url] = at;
        return linkCards.recordFailed(url);
      },
    },
  };
  await readLinkPages(deps);
  const began = new Date('2027-01-01T10:00:00+09:00');
  expect(listedAt).toEqual({ [found]: began, [missing]: began });
});
