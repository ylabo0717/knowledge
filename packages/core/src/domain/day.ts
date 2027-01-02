/**
 * 暦の日の数え方。日（YYYY-MM-DD）はすべて、全体設定の時間帯（SiteSettings.timeZone）の暦の日。
 * 時間帯は「Asia/Tokyo」のような地域の名前で渡す。夏時間のある地域では、UTC との差も 1 日の長さも日によって変わる
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 作るのに時間がかかるので、時間帯ごとに 1 つを使い回す */
const clocks = new Map<string, Intl.DateTimeFormat>();

function clockIn(timeZone: string): Intl.DateTimeFormat {
  let clock = clocks.get(timeZone);
  if (clock === undefined) {
    clock = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'iso8601',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    clocks.set(timeZone, clock);
  }
  return clock;
}

/** at に timeZone の時計が指す日時を、UTC の日時とみなした Date（getUTCHours などで時計の値を読む） */
export function wallClock(at: Date, timeZone: string): Date {
  const parts = Object.fromEntries(
    clockIn(timeZone)
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  );
  // 10000 年からは、ISO 8601 の書き方では符号と 6 桁が要る。9999-12-31 で絞ると、次の日の始まりを数える
  const year = `+${parts.year?.padStart(6, '0')}`;
  return new Date(
    `${year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`,
  );
}

/** at が timeZone で何日か（YYYY-MM-DD） */
export const dayAt = (at: Date, timeZone: string): string =>
  wallClock(at, timeZone).toISOString().split('T')[0] as string;

/** day（YYYY-MM-DD）の n 日後（負なら前）の日 */
export function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS)
    .toISOString()
    .split('T')[0] as string;
}

/**
 * local（YYYY-MM-DDTHH:mm）を timeZone の時計が指す時刻。時計を戻す日に 2 回指すなら早いほう、進める日に飛ばして指さないなら、飛んだ直後から同じだけ進めた時刻
 */
export function timeAt(local: string, timeZone: string): Date {
  const wanted = Date.parse(`${local}:00Z`);
  // その前後の日の、UTC との差。切り替わりが近ければ 2 つが違い、どちらかで読んだ時刻が正しい
  const times = [-DAY_MS, DAY_MS].map((near) => {
    const at = new Date(wanted + near);
    return wanted - (wallClock(at, timeZone).getTime() - at.getTime());
  });
  const reached = times.filter((at) => wallClock(new Date(at), timeZone).getTime() >= wanted);
  return new Date(Math.min(...reached));
}

/** day（YYYY-MM-DD）が timeZone で始まる時刻 */
export const startOfDay = (day: string, timeZone: string): Date => timeAt(`${day}T00:00`, timeZone);
