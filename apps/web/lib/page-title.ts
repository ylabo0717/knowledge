import type { Metadata } from 'next';
import type { Messages } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { serverApi } from './api-server';
import { getNoteWords } from './get-note-words';
import { pageFailure } from './page-failure';
import { historyNoteTitle } from './revision-display';
import type { USAGE_PAGES } from './usage-display';

/**
 * ブラウザーのタブ・履歴・ブックマークに出す題。後ろの「 | knowledge」は app/layout.tsx が足す。
 * 題はページの中身を待たせない。ログインの画面や 404 の画面へ移すかは、題ではなくページの中身（forPage）が決める
 */

/** 値を差し込まない見出し（title）を持つ文言の名前 */
type Headed = {
  [N in keyof Messages]: Messages[N] extends { title: string } ? N : never;
}[keyof Messages];

/** 画面の見出しと同じ題を付ける。ページで `export const generateMetadata = headingTitle('Tags')` と書く */
export function headingTitle(name: Exclude<Headed, 'Tag'>): () => Promise<Metadata> {
  return async () => ({ title: (await getTranslations(name))('title') });
}

/** 利用状況の題（「利用状況（読む）」）。4 枚の見出しは同じなので、タブの名前を添えて見分けられるようにする */
export function usageTitle(page: (typeof USAGE_PAGES)[number][1]): () => Promise<Metadata> {
  return async () => {
    const [t, tParts] = await Promise.all([
      getTranslations('PageTitles'),
      getTranslations('UsageParts'),
    ]);
    return { title: t('usage', { page: tParts(`page.${page}`) }) };
  };
}

/** 全体設定の題（「全体設定（ログイン）」）。見出しは同じなので、タブの名前を添えて見分けられるようにする */
export function settingsTitle(
  page:
    | 'siteGuide'
    | 'announcement'
    | 'login'
    | 'sso'
    | 'mail'
    | 'mailTemplates'
    | 'semanticSearch'
    | 'usageRecords',
): () => Promise<Metadata> {
  return async () => {
    const [t, tTabs] = await Promise.all([
      getTranslations('PageTitles'),
      getTranslations('SettingsTabs'),
    ]);
    return { title: t('settings', { page: tTabs(`page.${page}`) }) };
  };
}

/** ノート・人・ファイル・本が見つからないとき（404 の画面）の題 */
export const notFoundTitle = headingTitle('NotFound');

/**
 * 取ったデータから付ける題。null と、見つからない失敗では 404 の画面の題、ほかの失敗では knowledge だけにする。
 * ページの中身と同じ引数で取れば、React が 1 回の要求にまとめる
 */
export async function dataTitle(title: Promise<string | null>): Promise<Metadata> {
  try {
    const found = await title;
    return found === null ? notFoundTitle() : { title: found };
  } catch (error) {
    return pageFailure(error) === 'not-found' ? notFoundTitle() : {};
  }
}

/** ノートの題。まだ公開していないノートは、持ち主にだけ下書きの題 */
export async function noteTitle(id: string): Promise<string> {
  const api = await serverApi();
  const note = await api.notes.get({ id, format: 'none' }).catch((error: unknown) => {
    if (pageFailure(error) !== 'not-found') throw error;
    return api.notes.getDraft({ id });
  });
  return (await getNoteWords()).displayTitle(note.title);
}

/** 書く画面の題（「…を編集」）。書く画面を開けるのは持ち主だけ */
export async function editTitle(id: string): Promise<string> {
  const { title } = await (await serverApi()).notes.getDraft({ id });
  const { displayTitle } = await getNoteWords();
  return (await getTranslations('PageTitles'))('editNote', { title: displayTitle(title) });
}

/** 本の題 */
export async function bookTitle(id: string): Promise<string> {
  return (await (await serverApi()).books.get({ id })).title;
}

/** 本を編集する画面の題（「…を編集」） */
export async function editBookTitle(id: string): Promise<string> {
  return (await getTranslations('PageTitles'))('editNote', { title: await bookTitle(id) });
}

/** 版の履歴の題（「…の変更履歴」）。ノートの題は画面の中身と同じ決め方（historyNoteTitle） */
export async function historyTitle(id: string): Promise<string> {
  const api = await serverApi();
  const [{ revisions }, draft] = await Promise.all([
    api.revisions.list({ id }),
    api.notes.getDraft({ id }).catch((error: unknown) => {
      if (pageFailure(error) !== 'not-found') throw error;
      return null;
    }),
  ]);
  const { displayTitle } = await getNoteWords();
  const title = displayTitle(historyNoteTitle(draft, revisions));
  return (await getTranslations('PageTitles'))('revisions', { title });
}

/** 「使い方」のページの題 */
export async function helpTitle(slug: string): Promise<string> {
  const locale = await getLocale();
  return (await (await serverApi()).manual.get({ slug, locale })).title;
}
