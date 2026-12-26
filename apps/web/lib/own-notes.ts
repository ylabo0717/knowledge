import { ownNoteState } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import type { Locale } from 'next-intl';
import type { z } from 'zod';
import type { Words } from '../i18n/words';
import type { ApiClient, NoteDraft, OwnNote } from './api';
import type { ApiErrorText } from './api-error-message';
import { newNotePath } from './note-display';
import { paramText, setTextSearch, type TextSearch, textSearchParams } from './text-search';

/** 自分のノートの画面（/me/notes）の絞り込みと、一覧での見せ方 */

type OwnNoteState = z.infer<typeof ownNoteState>;

export interface OwnNotesQuery extends TextSearch {
  state: OwnNoteState;
  tag?: string;
  cursor?: string;
}

/** URL の絞り込みを読む。知らない値は無視して絞らない */
export function ownNotesQuery(
  params: Record<string, string | string[] | undefined>,
): OwnNotesQuery {
  const tag = paramText(params.tag);
  const cursor = paramText(params.cursor);
  return {
    state: ownNoteState.safeParse(params.state).data ?? 'all',
    ...(tag !== undefined && { tag }),
    ...textSearchParams(params),
    ...(cursor !== undefined && { cursor }),
  };
}

/** 自分のノートの画面のパス。open を渡すと、そのノートを一覧の右で開く */
export function ownNotesPath(
  { state, tag, cursor, ...search }: OwnNotesQuery,
  open?: string,
): string {
  const path = open === undefined ? '/me/notes' : `/me/notes/${encodeURIComponent(open)}`;
  const params = new URLSearchParams();
  if (state !== 'all') params.set('state', state);
  if (tag) params.set('tag', tag);
  setTextSearch(params, search);
  if (cursor) params.set('cursor', cursor);
  const query = params.toString();
  return query === '' ? path : `${path}?${query}`;
}

// サーバーの時間帯によらず日本時間で分け、日本時間で出す（note-display.ts の formatDateTime と同じ）
const timeZone = 'Asia/Tokyo';
const isoDay = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone });
const dates = (locale: string) => ({
  time: new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone }),
  monthDay: new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', timeZone }),
  fullDate: new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone }),
});
const formats = { ja: dates('ja-JP'), en: dates('en-US') } satisfies Record<Locale, unknown>;

/** 今日のメモの題（日本時間の今日の日付）。題がこれと同じ自分のノートを今日のメモとする */
const todayNoteTitle = (now: Date): string => isoDay.format(now);

/** 今日のメモを開くパス（me/notes/today/page.tsx）。別のタブで開くときと、押したときに行き先を調べられなかったときに使う */
export const TODAY_NOTE_PATH = '/me/notes/today';

/**
 * 今日のメモを開くパスを調べる。題が今日の日付の自分のノートがあればそれ（留めたもの、更新の新しいものの順に見て先頭の 1 つ）、
 * なければ、その題を入れた新しいノート（書き始めたときに作る）
 */
export async function findTodayNote(api: ApiClient, now: Date): Promise<string> {
  const title = todayNoteTitle(now);
  const { notes } = await api.me.notes.list({ title, limit: 1 });
  const [found] = notes;
  return found ? ownNotesPath({ state: 'all' }, found.id) : newNotePath({ title });
}

/** 未完了タスクの画面のパス。cursor は続きの位置 */
export const openTasksPath = (cursor?: string): string =>
  `/me/notes/tasks${cursor === undefined ? '' : `?${new URLSearchParams({ cursor })}`}`;

const DAY = 24 * 60 * 60_000;
/** 日本時間の日付で何日前か。今日なら 0 */
const daysAgo = (iso: string, now: Date) =>
  (Date.parse(isoDay.format(now)) - Date.parse(isoDay.format(new Date(iso)))) / DAY;

const groups = [
  { key: 'today', within: 0 },
  { key: 'week', within: 7 },
  { key: 'month', within: 30 },
  { key: 'older', within: Number.POSITIVE_INFINITY },
] as const;

/** 日付の近さの組。見出しの文言は OwnNotes の group */
export type OwnNoteGroup = 'pinned' | (typeof groups)[number]['key'];

/** 留めたものを先に、更新の新しい順に並んだノートを、並びのまま「ピン留め」と日付の近さの組に分ける。空の組は返さない。いまの時刻は呼ぶ側が渡す */
export function groupByUpdated<T extends { updatedAt: string; pinned: boolean }>(
  notes: readonly T[],
  now: Date,
): { key: OwnNoteGroup; notes: T[] }[] {
  const groupOf = (note: T) => {
    const days = daysAgo(note.updatedAt, now);
    return groups.find((group) => days <= group.within);
  };
  return [
    { key: 'pinned' as const, notes: notes.filter((note) => note.pinned) },
    ...groups.map((group) => ({
      key: group.key,
      notes: notes.filter((note) => !note.pinned && groupOf(note) === group),
    })),
  ].filter((group) => group.notes.length > 0);
}

/** 一覧の日時。今日なら時刻、それより前は日付（今年なら年を省く） */
export function ownNoteTime(iso: string, now: Date, locale: Locale): string {
  const { time, monthDay, fullDate } = formats[locale];
  const at = new Date(iso);
  if (daysAgo(iso, now) <= 0) return time.format(at);
  const sameYear = isoDay.format(at).slice(0, 4) === isoDay.format(now).slice(0, 4);
  return (sameYear ? monthDay : fullDate).format(at);
}

/** 公開の状態の印。未公開のノートがふつうの置き場所なので、未公開には付けない */
export function ownNoteLabels(
  note: Pick<OwnNote, 'publishedRevision' | 'visibility' | 'hasUnpublishedChanges'>,
  t: Words<'OwnNotes'>,
): string[] {
  if (note.publishedRevision === null) return [];
  return [
    t(`state.${note.visibility}`),
    ...(note.hasUnpublishedChanges ? [t('state.changed')] : []),
  ];
}

/** 一覧に出る内容（題・書き出し・並び・印・数）が変わったかを比べる値。どれも確定した下書きと公開の状態から描く */
export function listedAs({
  version,
  publishedRevision,
  visibility,
}: Pick<NoteDraft, 'version' | 'publishedRevision' | 'visibility'>): string {
  return `${version}:${publishedRevision}:${visibility}`;
}

/** 書く画面の左の列の、最後に見ていた送り位置。view はそのとき並べていた一覧（絞り込みと続きの位置） */
export interface PanePosition {
  view: string;
  top: number;
}

/**
 * 列を描いたときの送り位置。同じ一覧なら前の位置を引き継ぎ、違う一覧なら先頭から見せる。
 * 開いているノートの行（row は列の中身の上端からの位置）がその位置で見えなければ、行の上端まで送る
 */
export function paneScrollTop({
  saved,
  view,
  height,
  row,
}: {
  saved: PanePosition | undefined;
  view: string;
  height: number;
  row: { top: number; bottom: number } | null;
}): number {
  const top = saved?.view === view ? saved.top : 0;
  const hidden = row !== null && (row.top < top || row.bottom > top + height);
  return hidden ? row.top : top;
}

/** 留める・外すができなかったときに出す文。何度送っても同じ結果になるので、届いたか分からないときも押し直せばよい */
export function pinFailure(
  error: unknown,
  want: boolean,
  t: Words<'PinButton'>,
  errorText: ApiErrorText,
): string {
  if (error instanceof ORPCError && error.status < 500) {
    if (error.status === 404) {
      return t('gone');
    }
    return errorText(error);
  }
  return t(want ? 'pinFailed' : 'unpinFailed');
}
