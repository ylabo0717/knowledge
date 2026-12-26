import type { Locale } from './locale.js';
import type { ImageSize } from './size.js';

/** 「使い方」のページの分類。人ではなく、やりたいことで分ける。admin だけは管理者のもの */
export type ManualSection = 'start' | 'read' | 'write' | 'admin';

/** 「使い方」の一覧の 1 行 */
export interface ManualEntry {
  slug: string;
  section: ManualSection;
  title: string;
}

/** 変換を終えた 1 ページ。html も markdown も題の行を含まない */
export interface ManualPage extends ManualEntry {
  locale: Locale;
  /** AI が読むときの本文。画面の写真は除く（写真の中の番号は、本文の番号の付いた手順が説明している） */
  markdown: string;
  html: string;
}

/** 入れ替えるときに渡す 1 ページ */
export interface SearchableManualPage extends ManualPage {
  /** 言葉で探すときに照らし合わせる本文。markdown から太字の記号とリンク先を除き、画面で読める文字だけにする */
  searchText: string;
}

/** Git で管理しているファイルのままの 1 ページ。先頭の「# 」の行が題 */
export interface ManualSource {
  locale: Locale;
  slug: string;
  section: ManualSection;
  markdown: string;
  /** 本文の画像のパスと、画面で見せる大きさ。画像が届く前に場所を空けるために HTML に書く */
  imageSizes: ReadonlyMap<string, ImageSize>;
}
