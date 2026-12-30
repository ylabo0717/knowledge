import {
  contributionPeriod,
  contributionSince,
  type DayCount,
  insightMonths,
  type NoteViewTotals,
  REVIEW_TOP_NOTES,
  reviewPeriod,
  rollupDays,
  shiftDay,
  startOfTokyoDay,
  sumByDay,
  type ViewTotals,
} from '../domain/insights.js';
import { canManage, type NoteSummary, type Viewer } from '../domain/note.js';
import { tokyoDay } from '../domain/view.js';
import type {
  Clock,
  CommentRepository,
  LikeRepository,
  NoteRepository,
  NoteViewRepository,
} from '../ports/index.js';

/**
 * マイページの数字が使う接続口。読まれた数は計測のモジュールの集計から、草の版・ノート・バックリンクはノートのモジュールの、
 * いいねとコメントは反応のモジュールの公開している口から読む。モジュールをまたいで結合しない
 */
export interface InsightsDeps {
  views: NoteViewRepository;
  notes: NoteRepository;
  likes: LikeRepository;
  comments: CommentRepository;
  clock: Clock;
}

/** 月（YYYY-MM）ごとの、読まれた数 */
export interface MonthViewTotals extends ViewTotals {
  month: string;
}

/** 本人のノート 1 つの数。読まれた数は全期間の集計を合わせたもの */
export interface NoteNumbers extends NoteViewTotals {
  likes: number;
  backlinks: number;
}

/** 本人のノートごとの数 */
export interface NoteInsight extends NoteNumbers {
  readersPending: boolean;
  note: NoteSummary;
  /** 削除していないコメントの数。一覧と同じ見出しに付ける */
  comments: number;
}

/** マイページの数字（GET /me/insights） */
export interface MyInsights {
  rollupStartedAt: Date | null;
  inheritedCount: number;
  /**
   * 草。人として作った版と、人として書いた削除していないコメントの数を日ごとに合わせ、日本時間の今日を含む 365 日について
   * 日の古い順に。どちらもない日は含めない
   */
  contributions: DayCount[];
  /** 草の期間（日本時間の日、両端を含む）。画面は期間を決め直さず、これでマスを並べる */
  contributionPeriod: { from: string; to: string };
  /** 読者数の推移。日本時間の今月を含む 12 か月を古い順にすべて。ゴミ箱のノートの数も、完全に消すまでは含める */
  months: MonthViewTotals[];
  /** 公開したノートごとの数。一覧と同じ並び（公開した日時の新しい順） */
  notes: NoteInsight[];
}

/** 本人のノート 1 つと、期間に画面で読んだ人の数 */
export interface ReviewedNote {
  note: NoteSummary;
  readers: number;
}

/** 年間ふりかえり（GET /me/years/{year}）。読まれた数といいねは、本人の公開したことのあるノート（ゴミ箱のものは除く）のもの */
export interface YearReview {
  inheritedCount: number;
  /** 数えた期間（日本時間の日、両端を含む） */
  period: { from: string; to: string };
  /** この年に作ったノート。一覧と同じ並び（公開した日時の新しい順） */
  notes: NoteSummary[];
  /** 画面で読んだ人の数。同じ人がどのノートを何日読んでも 1 人 */
  readers: number;
  aiReferences: number;
  /** ほかの人から受け取ったいいねの数 */
  likes: number;
  /** 草。数え方は MyInsights と同じ */
  contributions: DayCount[];
  /** 読んだ人の多い順。いつ作ったノートかは問わない */
  topNotes: ReviewedNote[];
  /** この年より前に作ったノートのうち、読んだ人がいちばん多いもの */
  longRead: ReviewedNote | null;
}

const none: NoteViewTotals = { readers: 0, readersToday: 0, views: 0, aiReferences: 0 };

/**
 * 閲覧の集計のジョブ（10 分ごと）。日本時間の昨日と今日の集計を閲覧の記録から作り直す。何度動かしても、記録が同じなら同じ結果になる。
 * 昨日も集計し直すので、日が変わった直後の回でも、前の日の終わりに記録された閲覧を拾う
 */
export async function rollupViews(deps: Pick<InsightsDeps, 'views' | 'clock'>): Promise<void> {
  const startedAt = deps.clock.now();
  await deps.views.rollup(rollupDays(startedAt), startedAt);
}

/**
 * viewer 本人のマイページの数字（GET /me/insights）。返すのは本人の数字だけで、管理者でもほかの人の数字は返さない。
 * 草は人として作った版と人として書いた削除していないコメントの数で、AI の版とコメントは数えない。
 * ノートは本人の公開したことのあるノートで、非公開も含め、まだ公開していないものとゴミ箱のものは除く。
 * ノートごとの読まれた数は集計のジョブが作るので、閲覧から次の集計が成功するまで反映されない。月ごとの数は、読むときに記録から数える
 */
export async function getMyInsights(deps: InsightsDeps, viewer: Viewer): Promise<MyInsights> {
  const now = deps.clock.now();
  const me = viewer.userId;
  const months = insightMonths(now);
  const since = contributionSince(now);
  const [revisions, comments, daily, published] = await Promise.all([
    deps.notes.countHumanRevisionsByDay(me, since),
    deps.comments.countHumanByDay(me, since),
    deps.views.ownerDailyTotals(me, `${months[0]}-01`),
    deps.notes.listPublished(me),
  ]);
  const ids = published.map((n) => n.id);
  const [{ numbersOf, rollupStartedAt }, commentCounts] = await Promise.all([
    noteNumbers(deps, me, ids),
    deps.comments.countMany(ids),
  ]);

  const [from, to] = rollupDays(now);
  const uncounted = ids.filter((id) => numbersOf(id).readers === 0);
  const recent =
    uncounted.length === 0 ? null : await deps.views.periodTotals(uncounted, { from, to });

  return {
    rollupStartedAt,
    inheritedCount: published.filter((n) => n.inherited).length,
    contributions: sumByDay([...revisions, ...comments]),
    contributionPeriod: contributionPeriod(now),
    months: months.map((month) => {
      const inMonth = daily.filter((d) => d.day.startsWith(`${month}-`));
      return {
        month,
        readers: inMonth.reduce((sum, d) => sum + d.readers, 0),
        aiReferences: inMonth.reduce((sum, d) => sum + d.aiReferences, 0),
      };
    }),
    notes: published.map((note) => ({
      note,
      ...numbersOf(note.id),
      readersPending: (recent?.readersByNote.get(note.id) ?? 0) > 0,
      comments: commentCounts.get(note.id) ?? 0,
    })),
  };
}

/**
 * viewer 本人の、year（日本時間の暦の年）のふりかえり。まだ来ていない年は null。返すのは本人の数字だけで、だれが読んだかは返さない。
 * 集計のジョブを待たず、読むときに記録から数える
 */
export async function getYearReview(
  deps: InsightsDeps,
  viewer: Viewer,
  year: number,
): Promise<YearReview | null> {
  const period = reviewPeriod(year, deps.clock.now());
  if (period === null) return null;
  const me = viewer.userId;
  const from = startOfTokyoDay(period.from);
  const until = startOfTokyoDay(shiftDay(period.to, 1));
  const [published, revisions, comments] = await Promise.all([
    deps.notes.listPublished(me),
    deps.notes.countHumanRevisionsByDay(me, from),
    deps.comments.countHumanByDay(me, from),
  ]);
  const ids = published.map((note) => note.id);
  const [{ readers, aiReferences, readersByNote }, likes] = await Promise.all([
    deps.views.periodTotals(ids, period),
    deps.likes.countReceived(ids, { from, until, except: me }),
  ]);
  // 並べ替えは同じ数の並びを変えないので、同じ人数なら一覧の並びのまま
  const mostRead = published
    .map((note) => ({ note, readers: readersByNote.get(note.id) ?? 0 }))
    .filter((read) => read.readers > 0)
    .toSorted((a, b) => b.readers - a.readers);

  const notes = published.filter(({ createdAt }) => from <= createdAt && createdAt < until);
  return {
    period,
    notes,
    inheritedCount: notes.filter((n) => n.inherited).length,
    readers,
    aiReferences,
    likes,
    contributions: sumByDay([...revisions, ...comments]).filter(({ day }) => day <= period.to),
    topNotes: mostRead.slice(0, REVIEW_TOP_NOTES),
    longRead: mostRead.find(({ note }) => note.createdAt < from) ?? null,
  };
}

/**
 * 自分のノート 1 つの数（GET /notes/{id}/insights）。見せるのは書いた本人だけで、自分のノートでなければ
 * （ない・ほかの人の・ゴミ箱）、読める人でも共同編集者でも管理者でも null
 */
export async function getNoteInsight(
  deps: Pick<InsightsDeps, 'views' | 'notes' | 'likes' | 'clock'>,
  viewer: Viewer,
  id: string,
): Promise<NoteNumbers | null> {
  const draft = await deps.notes.findDraft(id);
  if (draft === null || !canManage(draft, viewer)) return null;
  return (await noteNumbers(deps, viewer.userId, [draft.id])).numbersOf(draft.id);
}

/** ノートごとの、これまでに読まれた数。読まれていないノートは 0。本人のノートの ID だけを渡す */
export async function countNoteViews(
  deps: Pick<InsightsDeps, 'views' | 'clock'>,
  ids: string[],
): Promise<Map<string, NoteViewTotals>> {
  if (ids.length === 0) return new Map();
  const { totals } = await deps.views.noteTotals(ids, tokyoDay(deps.clock.now()));
  return new Map(ids.map((id) => [id, totals.get(id) ?? none]));
}

/** 持ち主 owner のノート ids の数をまとめて数え、集計の開始時刻と ID から引く関数を返す。集計のないノートは 0 */
async function noteNumbers(
  deps: Pick<InsightsDeps, 'views' | 'notes' | 'likes' | 'clock'>,
  owner: string,
  ids: string[],
) {
  const [{ totals, rollupStartedAt }, likes, backlinks] = await Promise.all([
    deps.views.noteTotals(ids, tokyoDay(deps.clock.now())),
    deps.likes.countMany(ids),
    deps.notes.countBacklinks(ids, owner),
  ]);
  const numbersOf = (id: string): NoteNumbers => ({
    ...(totals.get(id) ?? none),
    likes: likes.get(id) ?? 0,
    backlinks: backlinks.get(id) ?? 0,
  });
  return { numbersOf, rollupStartedAt };
}
