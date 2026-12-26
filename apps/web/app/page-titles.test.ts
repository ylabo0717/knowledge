import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** 題を付けないページ。トップはサービスの名前だけを出し、今日のメモはすぐほかのページへ移る */
const UNTITLED = ['page.tsx', 'me/notes/today/page.tsx'];

describe('ブラウザーのタブの題', () => {
  it('どのページにも題を付ける（付け忘れると、どのタブも「knowledge」になって見分けられない）', () => {
    const app = import.meta.dirname;
    const untitled = globSync('**/page.tsx', { cwd: app }).filter(
      (page) =>
        !/^export (const|async function) (metadata|generateMetadata)\b/m.test(
          readFileSync(`${app}/${page}`, 'utf8'),
        ),
    );
    expect(untitled.sort()).toEqual([...UNTITLED].sort());
  });
});
