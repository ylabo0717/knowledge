import { appendFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SERVERS = ['api', 'worker', 'web'] as const;

/**
 * 外への接続を許すのは、テストがノートや設定に自分で書いた相手だけ。
 * ほかの相手が出たら、部品か機能が、利用者の知らないところで外へつないでいる（SCOPE.md の「絶対に入れないもの」）。ここに足さずに、つなぐ所を直す
 */
const WRITTEN_BY_TESTS = new Set([
  'example.com',
  'idp.example.com',
  'contoso.sharepoint.com',
  'www.youtube.com',
  'www.youtube-nocookie.com',
  'youtu.be',
]);

// テストを動かす別のプロセスにも、環境変数で同じ場所を渡す
process.env.E2E_OUTBOUND_DIR ??= mkdtempSync(join(tmpdir(), 'knowledge-e2e-outbound-'));
const logOf = (name: string) => join(process.env.E2E_OUTBOUND_DIR as string, name);

/** name のサーバーが外へつなぐのを止めて書き残す環境変数 */
export const blockOutbound = (name: (typeof SERVERS)[number]) => ({
  NODE_OPTIONS: `--require=${join(import.meta.dirname, 'block-outbound.cjs')}`,
  E2E_OUTBOUND_LOG: logOf(name),
});

/** ブラウザーが url を読み込もうとしたことを書き残す */
export function recordBrowserRequest(url: string) {
  const { protocol, hostname } = new URL(url);
  if (/^(https?|wss?):$/.test(protocol) && hostname !== 'localhost') {
    appendFileSync(logOf('browser'), `${hostname}\n`);
  }
}

/** すべてのテストのあとに、外への接続を確かめる（playwright.config.ts の globalTeardown） */
export default function checkOutbound() {
  const unwatched = SERVERS.filter((name) => !existsSync(logOf(name)));
  // 手元では、先に動いている pnpm dev を使うことがある
  if (unwatched.length > 0 && process.env.CI) {
    throw new Error(`外への接続を見張れていないサーバーがある: ${unwatched.join('、')}`);
  }
  const unexpected = [...SERVERS, 'browser'].flatMap((name) => {
    if (!existsSync(logOf(name))) return [];
    const hosts = new Set(readFileSync(logOf(name), 'utf8').split('\n').filter(Boolean));
    return [...hosts]
      .filter((host) => !WRITTEN_BY_TESTS.has(host))
      .map((host) => `${name} → ${host}`);
  });
  if (unexpected.length > 0) {
    throw new Error(`テストが書いていない相手へ、外につなごうとした:\n${unexpected.join('\n')}`);
  }
}
