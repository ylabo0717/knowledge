import type { ManualEntry } from './api';

/** アプリの「使い方」の一覧のパス */
export const HELP_PATH = '/help';

export const helpPath = (slug: string) => `${HELP_PATH}/${encodeURIComponent(slug)}`;

/** 分類ごとに分けたページ。分類もページも、届いた順（読む順）のまま並べる */
export const helpSections = (pages: ManualEntry[]) =>
  [...new Set(pages.map(({ section }) => section))].map(
    (section) => [section, pages.filter((page) => page.section === section)] as const,
  );
