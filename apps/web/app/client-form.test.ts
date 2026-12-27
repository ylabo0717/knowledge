import { globSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('入力を URL に残さないよう、JavaScript で送るフォームは ClientForm を使うか POST を指定する', () => {
  const cwd = `${import.meta.dirname}/..`;
  const unsafe = globSync('{app,components,lib}/**/*.tsx', { cwd })
    .filter((file) => !file.endsWith('.test.tsx'))
    .filter((file) => {
      const source = readFileSync(`${cwd}/${file}`, 'utf8');
      return [...source.matchAll(/<form\b([^>]*)>/g)].some(
        ([, props]) => !/\bmethod="post"/.test(props ?? ''),
      );
    });
  expect(unsafe).toEqual([]);
});
