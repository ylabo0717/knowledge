import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { claudeDesktopExtension } from './claude-desktop';

const text = {
  description: '説明',
  urlTitle: '接続先',
  urlDescription: '接続先の説明',
  tokenTitle: 'トークン',
  tokenDescription: 'トークンの説明',
};

/** 圧縮していない ZIP の中身を、末尾の目次から読む */
async function unzip(zip: Blob): Promise<Map<string, string>> {
  const bytes = Buffer.from(await zip.arrayBuffer());
  const files = new Map<string, string>();
  let entry = bytes.indexOf('PK\x01\x02');
  while (entry !== -1) {
    const size = bytes.readUInt32LE(entry + 20);
    const nameEnd = entry + 46 + bytes.readUInt16LE(entry + 28);
    const local = bytes.readUInt32LE(entry + 42);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    files.set(
      bytes.toString('utf8', entry + 46, nameEnd),
      bytes.toString('utf8', start, start + size),
    );
    entry = bytes.indexOf('PK\x01\x02', nameEnd);
  }
  return files;
}

const server = readFileSync(`${import.meta.dirname}/../public/claude-desktop/server.mjs`, 'utf8');

/** 配った版ごとの中身。利用者は、入れてある拡張が古いことを版でしか見分けられない */
const RELEASED: Record<string, string> = {
  '1.0.0': '84a2ba589a0f4035',
};

it('中継か manifest を変えたら、版も上げている', async () => {
  const files = await unzip(await claudeDesktopExtension('', 'ja', server, text));
  const { version, ...manifest } = JSON.parse(files.get('manifest.json') ?? '');
  const content = createHash('sha256')
    .update(JSON.stringify([manifest, server]))
    .digest('hex')
    .slice(0, 16);
  expect(
    RELEASED[version],
    `claude-desktop.ts の VERSION を上げ、RELEASED に '${content}' の行を足す（配ったあとの行は書き換えない）`,
  ).toBe(content);
});

it('拡張ファイルには中継のスクリプトが入り、接続先は開いている画面から埋め、トークンは秘密として入力してもらう', async () => {
  const files = await unzip(
    await claudeDesktopExtension('https://knowledge.example.com/mcp', 'ja', server, text),
  );
  const manifest = JSON.parse(files.get('manifest.json') ?? '');
  expect(files.get(manifest.server.entry_point)).toBe(server);
  expect(manifest.user_config.url.default).toBe('https://knowledge.example.com/mcp');
  expect(manifest.user_config.token.sensitive).toBe(true);
  // 起動の引数は、ほかのプログラムからも見える
  expect(JSON.stringify(manifest.server.mcp_config.args)).not.toContain('user_config');
  // 中継が読む環境変数を、すべて渡している
  const used = new Set(Array.from(server.matchAll(/KNOWLEDGE_[A-Z_]+/g), ([name]) => name));
  expect(new Set(Object.keys(manifest.server.mcp_config.env))).toEqual(used);
});
