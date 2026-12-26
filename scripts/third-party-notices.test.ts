import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { formatNotices } from './third-party-notices.mjs';

it('同じ文面のライセンスは 1 つにまとめ、使っているパッケージを名前の順に並べる', () => {
  const text = formatNotices([
    { name: 'b', version: '2.0.0', license: 'MIT', texts: ['MIT License\nCopyright X\n'] },
    { name: 'a', version: '1.0.0', license: 'MIT', texts: ['MIT License\r\nCopyright X'] },
    { name: 'c', version: '3.0.0', license: 'ISC', texts: ['ISC License', 'NOTICE of c'] },
  ]);
  expect(text.match(/MIT License/g)).toHaveLength(1);
  expect(text).toContain('a@1.0.0 (MIT)\nb@2.0.0 (MIT)\n\nMIT License\nCopyright X\n');
  expect(text).toContain('c@3.0.0 (ISC)\n\nISC License\n\nNOTICE of c\n');
});

it('版のないものは、名前だけを書く', () => {
  const text = formatNotices([{ name: 'icons', license: 'ISC', texts: ['ISC License'] }]);
  expect(text).toContain('icons (ISC)\n\nISC License\n');
});

it('ライセンスの文書を含まないパッケージは、ライセンスの名前と配布元を書く', () => {
  const text = formatNotices([
    { name: 'd', version: '1.0.0', license: 'MIT', homepage: 'https://example.com/d', texts: [] },
  ]);
  expect(text).toContain('d@1.0.0 (MIT) https://example.com/d');
});

describe('本番のイメージに入れる文書', () => {
  const root = join(import.meta.dirname, '..');
  let text: string;

  beforeAll(() => {
    text = execFileSync('node', [join(root, 'scripts/third-party-notices.mjs')], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    // --testTimeout は、ここには効かない
  }, 30_000);

  it('アプリが packages/* を通して使うパッケージも入れる', () => {
    const used = readdirSync(join(root, 'packages')).flatMap((dir) => {
      const { dependencies = {} } = JSON.parse(
        readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'),
      );
      return Object.keys(dependencies).filter((name) => !name.startsWith('@knowledge/'));
    });
    expect(used).toContain('postgres');
    expect(used.filter((name) => !text.includes(`\n${name}@`))).toEqual([]);
  });

  it('npm の外から写したもののライセンスの文書（LICENSE.<名前>）も入れる', () => {
    const files = execFileSync('git', ['ls-files', '*/LICENSE.*'], { cwd: root, encoding: 'utf8' })
      .trim()
      .split('\n');
    expect(files).toContain('apps/web/components/ui/LICENSE.lucide');
    const missing = files.filter(
      (file) => !text.includes(readFileSync(join(root, file), 'utf8').trim()),
    );
    expect(missing).toEqual([]);
  });
});
