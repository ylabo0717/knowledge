import {
  type AttachmentWriter,
  attachmentIdsIn,
  newAttachmentWriters,
  writerLookup,
} from '../domain/attachment.js';
import { type Locale, locales } from '../domain/locale.js';
import type { Viewer } from '../domain/note.js';
import { SITE_GUIDE_TEMPLATES, type SiteGuide } from '../domain/site-guide.js';
import type { Clock, MarkdownRenderer, SettingGroupRepository } from '../ports/index.js';
import { isAdmin } from './admin.js';
import { NOTHING_TO_LINK } from './manual.js';
import { type NoteDeps, resolversFor } from './notes.js';

interface SiteGuideDeps {
  settingGroups: SettingGroupRepository;
}

/** 読む画面に出す案内と、AI が読む元の Markdown。updatedAt は管理者が最後に変えた日時で、ひな形のままなら null */
export interface SiteGuidePage {
  html: string;
  markdown: string;
  updatedAt: string | null;
}

/**
 * 「このサイトについて」を読む関数を作る。管理者が書いた言語はその案内を、ほかはひな形を返す。
 * ひな形はコードにあって変わらないので、一度変換したら使い回す。変換できなかったら、次に読むときにやり直す
 */
export function siteGuideReader(
  deps: SiteGuideDeps & { markdown: Pick<MarkdownRenderer, 'render'> },
): (locale: Locale) => Promise<SiteGuidePage> {
  const templates = new Map<Locale, SiteGuidePage>();
  return async (locale) => {
    const written = (await deps.settingGroups.get('siteGuide'))?.texts[locale];
    if (written !== undefined) return written;
    const known = templates.get(locale);
    if (known !== undefined) return known;
    const markdown = SITE_GUIDE_TEMPLATES[locale];
    const rendered = await deps.markdown.render(markdown, NOTHING_TO_LINK);
    if (rendered === null) {
      throw new Error(`「このサイトについて」のひな形を変換できない: ${locale}`);
    }
    const page = { html: rendered.html, markdown, updatedAt: null };
    templates.set(locale, page);
    return page;
  };
}

/** 案内がいま使うファイルと、それを書き入れた人 */
export async function siteGuideFiles(deps: SiteGuideDeps): Promise<AttachmentWriter[]> {
  const stored = await deps.settingGroups.get('siteGuide');
  if (stored === null) return [];
  const used = new Set(attachmentIdsIn(joined(viewOf(stored))));
  return stored.files.filter((file) => used.has(file.attachmentId));
}

/** 言語ごとの本文（Markdown） */
export type SiteGuideMarkdown = Record<Locale, string>;

/** 管理画面で見る案内。defaults はひな形 */
export type SiteGuideView = SiteGuideMarkdown & { defaults: SiteGuideMarkdown };

const markdownOf = (stored: SiteGuide | null, locale: Locale): string =>
  stored?.texts[locale]?.markdown ?? SITE_GUIDE_TEMPLATES[locale];

const viewOf = (stored: SiteGuide | null): SiteGuideView => ({
  ja: markdownOf(stored, 'ja'),
  en: markdownOf(stored, 'en'),
  defaults: SITE_GUIDE_TEMPLATES,
});

const joined = (texts: SiteGuideMarkdown) => locales.map((l) => texts[l]).join('\n');

const same = (a: SiteGuideMarkdown, b: SiteGuideMarkdown) => locales.every((l) => a[l] === b[l]);

/** 管理画面で見る案内 */
export async function getSiteGuide(
  deps: SiteGuideDeps,
  viewer: Viewer,
): Promise<SiteGuideView | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return viewOf(await deps.settingGroups.get('siteGuide'));
}

/** changed: base を見たあとにほかの管理者が変えていて、何も変えなかった。too_complex: 本文を変換できず、何も変えなかった */
export type SiteGuideUpdateResult =
  | { kind: 'saved'; view: SiteGuideView }
  | { kind: 'changed'; current: SiteGuideView }
  | { kind: 'too_complex' }
  | { kind: 'forbidden' };

/** 案内を next に変える。base は変える人が見ていた本文で、ほかの設定と同じく、いまの本文と照合する */
export async function updateSiteGuide(
  deps: SiteGuideDeps &
    Pick<NoteDeps, 'notes' | 'users' | 'attachments' | 'markdown'> & { clock: Clock },
  viewer: Viewer,
  next: SiteGuideMarkdown,
  base: SiteGuideMarkdown,
): Promise<SiteGuideUpdateResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  for (;;) {
    const stored = await deps.settingGroups.get('siteGuide');
    const current = viewOf(stored);
    if (same(current, next)) return { kind: 'saved', view: current };
    if (!same(current, base)) return { kind: 'changed', current };
    const at = deps.clock.now();
    const files = filesAfter(stored, current, next, viewer.userId);
    const texts: SiteGuide['texts'] = {};
    for (const locale of locales) {
      const markdown = next[locale];
      // 初期の文面と同じ言語は残さず、ひな形をあとで直したときに、直したものを使う
      if (markdown === SITE_GUIDE_TEMPLATES[locale]) continue;
      const kept = stored?.texts[locale];
      if (kept?.markdown === markdown) {
        texts[locale] = kept;
        continue;
      }
      const rendered = await deps.markdown.render(markdown, {
        // だれでも読むページなので、保存する人にだけ読めるノートへはリンクしない。ノートがあることと ID も知らせない
        ...resolversFor(deps, viewer.userId, null),
        files: (ids) => {
          const used = new Set(ids);
          return deps.attachments.findUploaded(files.filter((f) => used.has(f.attachmentId)));
        },
      });
      if (rendered === null) return { kind: 'too_complex' };
      texts[locale] = { markdown, html: rendered.html, updatedAt: at.toISOString() };
    }
    const value = { texts, files };
    const updated = await deps.settingGroups.update('siteGuide', value, stored, {
      actorId: viewer.userId,
      action: 'settings.site_guide_changed',
      targetId: null,
      detail: JSON.stringify({ ja: next.ja, en: next.en }),
      at,
    });
    if (updated) return { kind: 'saved', view: viewOf(value) };
    // 読んでから書くまでの間に、ほかの管理者が変えた。いまの案内ともう一度照合する
  }
}

/** 書き入れた人の記録に、本文を current から next に変える writerId の人の分を足す */
function filesAfter(
  stored: SiteGuide | null,
  current: SiteGuideMarkdown,
  next: SiteGuideMarkdown,
  writerId: string,
): AttachmentWriter[] {
  const known = stored?.files ?? [];
  const isKnown = writerLookup(known);
  const added = newAttachmentWriters(joined(current), joined(next), writerId).filter(
    (file) => !isKnown(file),
  );
  return [...known, ...added];
}
