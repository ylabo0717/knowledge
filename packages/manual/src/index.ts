import { existsSync, readFileSync } from 'node:fs';
import { imageSize, locales, type ManualSection, type ManualSource } from '@knowledge/core';

/**
 * アプリの「使い方」（/help）に出すページ。並べる順に書く。本文は pages/<言語>/<slug>.md に置き、先頭の「# 」の行を題にする。
 * ページを足すときは、ここに 1 行足し、日本語と英語の両方を書く（どちらかがないとテストが落ちる）。
 * 分類は人ではなくやりたいことで分ける（だれでも読むし書く）。admin は管理者の一覧にだけ並ぶ
 */
const MANUAL_PAGES = [
  { slug: 'getting-started', section: 'start' },
  { slug: 'search', section: 'read' },
  { slug: 'read-later', section: 'read' },
  { slug: 'follow-updates', section: 'read' },
  { slug: 'mute', section: 'read' },
  { slug: 'react', section: 'read' },
  { slug: 'notifications', section: 'read' },
  { slug: 'publish', section: 'write' },
  { slug: 'editor', section: 'write' },
  { slug: 'markdown', section: 'write' },
  { slug: 'tables', section: 'write' },
  { slug: 'blocks', section: 'write' },
  { slug: 'diagrams', section: 'write' },
  { slug: 'attachments', section: 'write' },
  { slug: 'edit-image', section: 'write' },
  { slug: 'relations', section: 'write' },
  { slug: 'visibility', section: 'write' },
  { slug: 'co-edit', section: 'write' },
  { slug: 'edit-and-delete', section: 'write' },
  { slug: 'note-marks', section: 'write' },
  { slug: 'books', section: 'write' },
  { slug: 'my-page', section: 'write' },
  { slug: 'connect-ai', section: 'ai' },
  { slug: 'claude-code', section: 'ai' },
  { slug: 'ai-review', section: 'ai' },
  { slug: 'admin-setup', section: 'admin' },
  { slug: 'admin-sso', section: 'admin' },
  { slug: 'admin-users', section: 'admin' },
  { slug: 'admin-site-guide', section: 'admin' },
  { slug: 'admin-announcement', section: 'admin' },
  { slug: 'admin-usage', section: 'admin' },
  { slug: 'admin-troubleshoot', section: 'admin' },
] as const satisfies { slug: string; section: ManualSection }[];

/** あるページの slug。画面からリンクするとき、ないページを指さないようにする */
export type ManualSlug = (typeof MANUAL_PAGES)[number]['slug'];

/** 本文の画像（![…](/manual/ja/….png)。操作を見せる動く画像は .webp）。画面が public/manual/ に写して配る（apps/web/scripts/copy-manual-images.mjs） */
const IMAGE = /\]\((\/manual\/([^)]+\.(png|webp)))\)/g;

/**
 * 倍の細かさで撮ってある（apps/e2e/manual/）画像を、画面で見せる大きさ。
 * まだ撮っていない画像は除く。新しいページの画像は、そのページを入れて起動した画面で撮るので、ないと起動できないのでは撮れない。
 * 撮り忘れは apps/web/app/help/manual.test.ts が落とす
 */
function imageSizesIn(markdown: string) {
  return new Map(
    [...markdown.matchAll(IMAGE)].flatMap(([, path = '', name = '', type]) => {
      const file = new URL(`../images/${name}`, import.meta.url);
      const size = existsSync(file) ? imageSize(readFileSync(file), `image/${type}`) : null;
      return size === null ? [] : [[path, { width: size.width / 2, height: size.height / 2 }]];
    }),
  );
}

/** どの言語にも、すべてのページを並べる順に返す。markdown は題の行も含む、ファイルのままの本文。imageSizes は本文の画像の縦横 */
export function readManual(): ManualSource[] {
  return locales.flatMap((locale) =>
    MANUAL_PAGES.map(({ slug, section }) => {
      const file = new URL(`../pages/${locale}/${slug}.md`, import.meta.url);
      const markdown = readFileSync(file, 'utf8');
      return { locale, slug, section, markdown, imageSizes: imageSizesIn(markdown) };
    }),
  );
}
