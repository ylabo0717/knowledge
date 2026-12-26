import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');

/** ファイルの中で読むもの。型だけの import は実行時に読まないので除く */
function parse(file: string) {
  const code = readFileSync(file, 'utf8');
  const specifiers = [
    ...code.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'(\.[^']+)';/gm),
    ...code.matchAll(/\bimport\('(\.[^']+)'\)/g),
  ].map((match) => match[1] ?? '');
  return {
    client: /^'use client';/m.test(code),
    imports: specifiers.flatMap((specifier) => {
      const path = join(dirname(file), specifier);
      const found = [`${path}.tsx`, `${path}.ts`].find(existsSync);
      return found === undefined ? [] : [found];
    }),
    uses: [...code.matchAll(/\buseTranslations\('([^'.]+)/g)].map((match) => match[1] ?? ''),
    provides: [...code.matchAll(/<ClientMessages\s+names=\{\[([^\]]*)\]\}/g)].flatMap((match) =>
      [...(match[1] ?? '').matchAll(/'([^']+)'/g)].map((name) => name[1] ?? ''),
    ),
  };
}
const files = new Map<string, ReturnType<typeof parse>>();
function read(file: string) {
  const parsed = files.get(file) ?? parse(file);
  files.set(file, parsed);
  return parsed;
}

/** 入口から読むファイルをたどり、ブラウザーで動く部品が引く文言と、サーバーの部品が渡す文言を集める */
function walk(entries: string[]) {
  const used = new Map<string, string>();
  const provided = new Set<string>();
  const seen = new Set<string>();
  const visit = (file: string, inClient: boolean) => {
    const { client, imports, uses, provides } = read(file);
    const browser = inClient || client;
    const key = `${browser} ${file}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (browser) for (const name of uses) used.set(name, relative(web, file));
    for (const name of provides) provided.add(name);
    for (const next of imports) visit(next, browser);
  };
  for (const entry of entries) visit(entry, false);
  return { used, provided };
}

describe('ブラウザーの部品に渡す文言', () => {
  const rootLayout = join(web, 'app/layout.tsx');
  const pages = globSync('app/**/{page,error,not-found,loading}.tsx', { cwd: web });

  it.each(pages)(
    '%s のブラウザーの部品が引く文言は、どれも ClientMessages で渡している',
    (page) => {
      const { used, provided } = walk([rootLayout, join(web, page)]);
      expect([...used].filter(([name]) => !provided.has(name))).toEqual([]);
    },
  );
});
