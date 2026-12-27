import type { Locale } from '../domain/locale.js';
import { SITE_GUIDE_TEMPLATES } from '../domain/site-guide.js';
import type { MarkdownRenderer } from '../ports/index.js';
import { NOTHING_TO_LINK } from './manual.js';

/**
 * 「このサイトについて」の HTML を読む関数を作る。
 * ひな形はコードにあって変わらないので、一度変換したら使い回す。変換できなかったら、次に読むときにやり直す
 */
export function siteGuideReader(markdown: MarkdownRenderer): (locale: Locale) => Promise<string> {
  const templates = new Map<Locale, string>();
  return async (locale) => {
    const known = templates.get(locale);
    if (known !== undefined) return known;
    const rendered = await markdown.render(SITE_GUIDE_TEMPLATES[locale], NOTHING_TO_LINK);
    if (rendered === null) {
      throw new Error(`「このサイトについて」のひな形を変換できない: ${locale}`);
    }
    templates.set(locale, rendered.html);
    return rendered.html;
  };
}
