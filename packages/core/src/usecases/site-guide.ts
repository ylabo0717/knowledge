import type { Locale } from '../domain/locale.js';
import { SITE_GUIDE_TEMPLATES } from '../domain/site-guide.js';
import type { MarkdownRenderer } from '../ports/index.js';
import { NOTHING_TO_LINK } from './manual.js';

/**
 * 「このサイトについて」の HTML を読む関数を作る。
 * ひな形はコードにあって変わらないので、言語ごとに 1 回だけ変換して使い回す。変換できなかったら覚えず、次に読むときにやり直す
 */
export function siteGuideReader(markdown: MarkdownRenderer): (locale: Locale) => Promise<string> {
  const templates = new Map<Locale, Promise<string>>();
  const render = async (locale: Locale) => {
    const rendered = await markdown.render(SITE_GUIDE_TEMPLATES[locale], NOTHING_TO_LINK);
    if (rendered === null) {
      throw new Error(`「このサイトについて」のひな形を変換できない: ${locale}`);
    }
    return rendered.html;
  };
  return async (locale) => {
    const html = templates.get(locale) ?? render(locale);
    templates.set(locale, html);
    try {
      return await html;
    } catch (error) {
      templates.delete(locale);
      throw error;
    }
  };
}
