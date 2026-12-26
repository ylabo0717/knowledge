import type { Locale } from '../domain/locale.js';
import type { ManualEntry, ManualSource, SearchableManualPage } from '../domain/manual.js';
import type { Viewer } from '../domain/note.js';
import type { ManualRepository, MarkdownRenderer, RenderResolvers } from '../ports/index.js';
import { isAdmin } from './admin.js';

/** 「使い方」からは、ノート・人・ファイルを指さない（どのデータベースにも同じページを入れるので、指す先がない） */
const NOTHING_TO_LINK: RenderResolvers = {
  links: async () => [],
  mentions: async () => [],
  files: async () => [],
};

/** 画面の写真だけの段落 */
const PHOTO = /^!\[[^\]]*\]\([^)]*\)\n+/gm;
/** 太字の記号か、リンク（$1 は文字） */
const BOLD_OR_LINK = /\*\*|\[([^\]]*)\]\([^)]*\)/g;

async function toPage(
  markdown: MarkdownRenderer,
  { markdown: source, imageSizes, ...entry }: ManualSource,
): Promise<SearchableManualPage> {
  const [, title, body] = /^# ([^\n]+)\n+(.*)$/s.exec(source) ?? [];
  const rendered = body === undefined ? null : await markdown.render(body, NOTHING_TO_LINK);
  if (title === undefined || body === undefined || rendered === null) {
    throw new Error(`使い方のページを変換できない: ${entry.locale}/${entry.slug}`);
  }
  const html = rendered.html.replace(/(?<=<img src="([^"]*)")/g, (_, src: string) => {
    const size = imageSizes.get(src);
    return size === undefined
      ? ''
      : ` width="${size.width}" height="${size.height}" loading="lazy"`;
  });
  const text = body.replace(PHOTO, '');
  return { ...entry, title, html, markdown: text, searchText: text.replace(BOLD_OR_LINK, '$1') };
}

/** 「使い方」のすべてのページを sources に入れ替える。1 ページでも変換できなければ、何も変えずに投げる */
export async function replaceManual(
  deps: { manual: ManualRepository; markdown: MarkdownRenderer },
  sources: ManualSource[],
): Promise<void> {
  await deps.manual.replaceAll(
    await Promise.all(sources.map((source) => toPage(deps.markdown, source))),
  );
}

/**
 * 「使い方」の一覧。terms があれば、どの語も含むページだけにする。管理者のページは管理者にだけ並べる。
 * 使わない人の一覧を短くするためで、秘密だからではない（中身はリポジトリで公開している）。だから find では断らない
 */
export async function listManual(
  deps: { manual: ManualRepository },
  viewer: Viewer,
  locale: Locale,
  terms?: readonly string[],
): Promise<ManualEntry[]> {
  const entries = await deps.manual.list(locale, terms);
  return isAdmin(viewer) ? entries : entries.filter(({ section }) => section !== 'admin');
}
