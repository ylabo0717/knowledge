import { shiftDay, wallClock } from './day.js';
import type { Locale } from './locale.js';
import { type MailTemplates, type MailText, renderMail, toMailLine } from './mail-template.js';
import { linkFromMail } from './usage.js';

/** 週次のお知らせに並べるノートの数。残りは件数だけを書く */
export const WEEKLY_MAIL_NOTES = 5;

const MONDAY = 1;

/** 送り始める時 */
const START_HOUR = 9;

/**
 * now に送る週次のお知らせの対象の週（先週の月曜から日曜、両端を含む）。送るのは timeZone の月曜の 9 時から
 * その日の終わりまでで、ほかの時刻なら null。火曜からは送らないので、メールのサーバーが直ったときに古い知らせをまとめて送らない
 */
export function weeklyMailPeriod(now: Date, timeZone: string): { from: string; to: string } | null {
  const clock = wallClock(now, timeZone);
  if (clock.getUTCDay() !== MONDAY || clock.getUTCHours() < START_HOUR) return null;
  const today = clock.toISOString().slice(0, 10);
  return { from: shiftDay(today, -7), to: shiftDay(today, -1) };
}

/** 週次のお知らせに書くもの */
export interface WeeklyMailContent {
  period: { from: string; to: string };
  /** 先週、notes のどれかを読んだ人の数。1 以上 */
  readers: number;
  /** 先週読まれたノートのすべて。並べる順 */
  notes: { title: string; url: string; readers: number }[];
  myPageUrl: string;
  /** メールを止められる設定の URL */
  settingsUrl: string;
}

const people = (n: number) => (n === 1 ? '1 person' : `${n} people`);

/** 週次のお知らせの文面（MAIL_TEMPLATES）に入れる値の言葉 */
const weeklyWords = {
  ja: {
    day: (day: Date) => `${day.getUTCMonth() + 1}月${day.getUTCDate()}日`,
    readers: (n: number) => `${n} 人`,
    /** title は空なら題がない */
    note: (title: string, n: number) => `「${title || '無題'}」 ${n} 人`,
    more: (count: number) => `ほか ${count} 件`,
  },
  en: {
    day: (day: Date) =>
      day.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
    readers: people,
    note: (title: string, n: number) => `“${title || 'Untitled'}”: ${people(n)}`,
    more: (count: number) => `And ${count} more`,
  },
};

/** 週次のお知らせの件名と本文（平文） */
export function weeklyMail(
  { period, readers, notes, myPageUrl, settingsUrl }: WeeklyMailContent,
  locale: Locale,
  templates: MailTemplates,
): MailText {
  const words = weeklyWords[locale];
  const rest = notes.length - WEEKLY_MAIL_NOTES;
  const values = {
    readers: words.readers(readers),
    from: words.day(new Date(period.from)),
    to: words.day(new Date(period.to)),
    notes: [
      ...notes
        .slice(0, WEEKLY_MAIL_NOTES)
        .map((n) => `${words.note(toMailLine(n.title), n.readers)}\n${linkFromMail(n.url)}`),
      ...(rest > 0 ? [words.more(rest)] : []),
    ].join('\n\n'),
    url: linkFromMail(myPageUrl),
    settingsUrl: linkFromMail(settingsUrl),
  };
  return renderMail('weekly', locale, values, templates);
}
