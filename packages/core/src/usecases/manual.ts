import type { Locale } from '../domain/locale.js';
import type { ManualEntry, ManualSource, SearchableManualPage } from '../domain/manual.js';
import type { Viewer } from '../domain/note.js';
import type {
  ManualRepository,
  MarkdownRenderer,
  RenderResolvers,
  TextSearch,
} from '../ports/index.js';
import { isAdmin } from './admin.js';

/** 「使い方」とひな形からは、ノート・人・ファイルを指さない（どのデータベースでも同じ文なので、指す先がない） */
export const NOTHING_TO_LINK: RenderResolvers = {
  requestedBy: null,
  links: async () => [],
  mentions: async () => [],
  files: async () => [],
};

/** 画面の写真だけの段落 */
const PHOTO = /^!\[[^\]]*\]\([^)]*\)\n+/gm;
/** HTML のタグ。属性の値の中の > では終わらない */
const TAG = /<(?:"[^"]*"|[^">])*>/g;

/** 変換した HTML から、画面で読める文字だけを取り出す。文字の中の参照は、変換が書く < と & の 16 進だけ */
const readableText = (html: string): string =>
  html
    .replace(TAG, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    // 画面では、続く空白も改行も 1 つの空白に見える
    .replace(/\s+/g, ' ')
    .trim();

async function toPage(
  markdown: Pick<MarkdownRenderer, 'render'>,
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
  return {
    ...entry,
    title,
    html,
    markdown: body.replace(PHOTO, ''),
    searchText: readableText(rendered.html),
  };
}

/** 「使い方」のすべてのページを sources に入れ替える。1 ページでも変換できなければ、何も変えずに投げる */
export async function replaceManual(
  deps: { manual: ManualRepository; markdown: Pick<MarkdownRenderer, 'render'> },
  sources: ManualSource[],
): Promise<void> {
  await deps.manual.replaceAll(
    await Promise.all(sources.map((source) => toPage(deps.markdown, source))),
  );
}

/**
 * 「使い方」の一覧。search に語があれば、どの語も含むページだけにする。管理者のページは管理者にだけ並べる。
 * 使わない人の一覧を短くするためで、秘密だからではない（中身はリポジトリで公開している）。だから find では断らない
 */
export async function listManual(
  deps: { manual: ManualRepository },
  viewer: Viewer,
  locale: Locale,
  search?: TextSearch,
): Promise<ManualEntry[]> {
  const entries = await deps.manual.list(locale, search);
  return isAdmin(viewer) ? entries : entries.filter(({ section }) => section !== 'admin');
}
