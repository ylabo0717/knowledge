import { downloadZip } from 'client-zip';

/** 配るファイル（public/ai-review の中身のすべて） */
const FILES = [
  'agents.mjs',
  'browsers.mjs',
  'cli.mjs',
  'extension/background.js',
  'extension/content.js',
  'extension/host.js',
  'extension/manifest.json',
  'extension/popup.html',
  'extension/popup.js',
  'extension/sender.js',
  'extension/shared.mjs',
  'host.mjs',
  'install.mjs',
  'review.mjs',
];

/**
 * 利用者の PC の AI にレビューを頼むための連携プログラムと拡張機能（knowledge-ai-review.zip）を、ブラウザーの中で作る。
 * 中身を変えたら、public/ai-review/extension/manifest.json の version を上げる（ai-review-kit.test.ts が確かめる）。
 * つながる knowledge は、ここで入れる origin だけにする。連携プログラムは、ほかのサイトからの頼みを断る
 */
export async function aiReviewKit(origin: string, locale: string): Promise<Blob> {
  const files = await Promise.all(
    FILES.map(async (name) => {
      const response = await fetch(`/ai-review/${name}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { name, input: await response.text() };
    }),
  );
  return downloadZip([
    ...files,
    { name: 'config.json', input: JSON.stringify({ origins: [origin], locale }, null, 2) },
  ]).blob();
}
