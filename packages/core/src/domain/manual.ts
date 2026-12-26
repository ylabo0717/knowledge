import type { Locale } from './locale.js';

/** 「使い方」のページの分類。人ではなく、やりたいことで分ける。admin だけは管理者のもの */
export const manualSections = ['start', 'read', 'write', 'admin'] as const;
export type ManualSection = (typeof manualSections)[number];

/** 「使い方」の一覧の 1 行 */
export interface ManualEntry {
  slug: string;
  section: ManualSection;
  title: string;
}

/** 変換を終えた 1 ページ。html は題の行を含まない */
export interface ManualPage extends ManualEntry {
  locale: Locale;
  html: string;
}

/** Git で管理しているファイルのままの 1 ページ。先頭の「# 」の行が題 */
export interface ManualSource {
  locale: Locale;
  slug: string;
  section: ManualSection;
  markdown: string;
  /** 本文の画像のパスと、画面で見せる大きさ。画像が届く前に場所を空けるために HTML に書く */
  imageSizes: ReadonlyMap<string, { width: number; height: number }>;
}
