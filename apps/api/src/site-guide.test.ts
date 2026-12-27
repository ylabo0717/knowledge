import {
  MemorySettingGroupRepository,
  MemoryUserRepository,
  WorkerMarkdownRenderer,
} from '@knowledge/adapters';
import { siteGuideReader } from '@knowledge/core';
import { afterAll, expect, it } from 'vitest';

const markdown = new WorkerMarkdownRenderer();
afterAll(() => markdown.close());

it('「このサイトについて」のひな形は、どちらの言語も本物の変換を通り、「使い方」へのリンクになる', async () => {
  const read = siteGuideReader({
    markdown,
    settingGroups: new MemorySettingGroupRepository(new MemoryUserRepository()),
  });
  expect((await read('ja')).html).toMatch(/<a href="\/help"[^>]*>使い方<\/a>/);
  expect((await read('en')).html).toMatch(/<a href="\/help"[^>]*>Help<\/a>/);
});
