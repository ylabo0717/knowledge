import { MemoryManualRepository, WorkerMarkdownRenderer } from '@knowledge/adapters';
import { replaceManual } from '@knowledge/core';
import { readManual } from '@knowledge/manual';
import { afterAll, expect, it } from 'vitest';

const markdown = new WorkerMarkdownRenderer();
afterAll(() => markdown.close());

it('「使い方」のどのページも本物の変換を通り、画像は縦横の付いた img になる', async () => {
  const manual = new MemoryManualRepository();
  const sources = readManual();
  await replaceManual({ manual, markdown }, sources);
  for (const { locale, slug, imageSizes } of sources) {
    const html = (await manual.find(locale, slug))?.html;
    for (const [path, { width, height }] of imageSizes) {
      expect(html).toContain(
        `<img src="${path}" width="${width}" height="${height}" loading="lazy"`,
      );
    }
  }
  expect(await manual.list('ja')).toHaveLength(sources.length / 2);
});
