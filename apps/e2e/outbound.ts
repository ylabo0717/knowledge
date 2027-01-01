import { appendFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 送り元ごとの、外への接続を許す相手。許すのは、テストがノートや設定に自分で書いた相手だけ。
 * ほかの相手が出たら、部品か機能が、利用者の知らないところで外へつないでいる（SCOPE.md の「絶対に入れないもの」）。ここに足さずに、つなぐ所を直す
 */
const WRITTEN_BY_TESTS = {
  api: [],
  // 公開したノートの、リンクのカードを作る
  worker: ['example.com'],
  web: [],
  // 動画の再生を押したとき（external-video.spec.ts。テストが代わりのページを返すので、実際にはつながない）
  browser: ['www.youtube-nocookie.com', 'contoso.sharepoint.com'],
} satisfies Record<string, string[]>;
type Source = keyof typeof WRITTEN_BY_TESTS;

// テストを動かす別のプロセスにも、環境変数で同じ場所を渡す
process.env.E2E_OUTBOUND_DIR ??= mkdtempSync(join(tmpdir(), 'knowledge-e2e-outbound-'));
const logOf = (name: Source) => join(process.env.E2E_OUTBOUND_DIR as string, name);

/** name のサーバーが外へつなぐのを止めて書き残す環境変数 */
export const blockOutbound = (name: Exclude<Source, 'browser'>) => ({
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
  const problems = Object.entries(WRITTEN_BY_TESTS).flatMap(
    ([name, written]: [string, string[]]) => {
      const log = logOf(name as Source);
      if (!existsSync(log)) {
        // ブラウザーは外へつなごうとしたときだけ書く。手元では、先に動いている pnpm dev を使うことがある
        return name === 'browser' || !process.env.CI ? [] : [`${name}: 外への接続を見張れていない`];
      }
      const hosts = new Set(readFileSync(log, 'utf8').split('\n').filter(Boolean));
      return [...hosts]
        .filter((host) => !written.includes(host))
        .map((host) => `${name}: テストが書いていない ${host} へつなごうとした`);
    },
  );
  if (problems.length > 0) throw new Error(problems.join('\n'));
}
