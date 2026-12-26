import { reviewYear } from '@knowledge/contract';
import { yearOf } from './relative-time';

/** 年間ふりかえり（/me/years/{year}）の画面への入口 */

export const yearReviewPath = (year: number | string) => `/me/years/${year}`;

/** 公開したノートを作った年（日本時間）。重ねずに新しい順に並べ、マイページからそれぞれのふりかえりを開く */
export function writtenYears(notes: { createdAt: string }[]): string[] {
  const years = notes.map(({ createdAt }) => yearOf(new Date(createdAt)));
  return [...new Set(years)].sort().reverse();
}

/** URL の年。契約の範囲（reviewYear）の西暦を 4 桁の数字で書いたものだけを読み、ほかは null */
export function parseReviewYear(param: string): number | null {
  if (!/^\d{4}$/.test(param)) return null;
  const year = reviewYear.safeParse(param);
  return year.success ? year.data : null;
}

/**
 * マイページの上で、ふりかえりができたことを知らせる年。1 年を振り返る時期の 12 月はその年、1 月は前の年で、ほかの月は null。
 * today は日本時間の今日で、画面のサーバーの時計ではなく API の contributionPeriod の to を渡す
 */
export function announcedYear(today: string): number | null {
  const [year, month] = today.split('-').map(Number) as [number, number];
  if (month === 12) return year;
  return month === 1 ? year - 1 : null;
}
