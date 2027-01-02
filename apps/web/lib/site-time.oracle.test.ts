import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { dayIn, localTime, nextDayStart, timeAt } from './site-time';

const MINUTE = 60_000;
const HALF_HOUR = 30 * MINUTE;
const DAY = 48 * HALF_HOUR;

/** 2026 年の、UTC との差（分）と、差が変わる時刻。製品のコードと別に、公表されている切り替えの日時から書いた */
const OFFSETS: Record<string, [from: string, minutes: number][]> = {
  'Asia/Tokyo': [['2025-01-01T00:00Z', 540]],
  'America/New_York': [
    ['2025-11-02T06:00Z', -300],
    ['2026-03-08T07:00Z', -240],
    ['2026-11-01T06:00Z', -300],
  ],
  // 30 分だけ進める
  'Australia/Lord_Howe': [
    ['2025-10-04T15:30Z', 660],
    ['2026-04-04T15:00Z', 630],
    ['2026-10-03T15:30Z', 660],
  ],
  // 午前 0 時に切り替わり、1 時から始まる日と、0 時が 2 回ある日がある
  'America/Havana': [
    ['2025-11-02T05:00Z', -300],
    ['2026-03-08T05:00Z', -240],
    ['2026-11-01T05:00Z', -300],
  ],
};

const histories = Object.keys(OFFSETS).flatMap((zone) =>
  Array.from({ length: 365 }, (_, i) => ({
    zone,
    day: new Date(Date.parse('2026-01-01T00:00Z') + i * DAY).toISOString().slice(0, 10),
  })),
);
const at = (zone: string, day: string) => ({
  enumerated: histories.findIndex((h) => h.zone === zone && h.day === day),
});

/** at に zone の時計が指す日時（YYYY-MM-DDTHH:mm） */
function clockOf(at: number, zone: string): string {
  const [, minutes] = OFFSETS[zone]?.findLast(([from]) => Date.parse(from) <= at) ?? ['', 0];
  return new Date(at + minutes * MINUTE).toISOString().slice(0, 16);
}

/** zone の時計が local 以降を初めて指す時刻を、30 分ずつ進めて探す */
function firstReach(local: string, zone: string): number {
  let at = Date.parse(`${local}Z`) - DAY;
  while (clockOf(at, zone) < local) at += HALF_HOUR;
  return at;
}
const nextOf = (day: string) =>
  new Date(Date.parse(`${day}T00:00Z`) + DAY).toISOString().slice(0, 10);

interface Seen {
  entered: string;
  shown: string;
  next: string;
  lastDay: string;
}
const replaced = (seen: Partial<Seen>) => (trace: readonly Observation[]) =>
  trace.map((o) => ({ ...o, value: { ...(o.value as Seen), ...seen } }));

oracleProperty({
  id: 'web-site-time',
  owns: [
    'lib/site-time.ts#timeAt',
    'lib/site-time.ts#localTime',
    'lib/site-time.ts#dayIn',
    'lib/site-time.ts#nextDayStart',
  ],
  law: {
    statement:
      '欄に書いた日時は、全体設定の時間帯の時計がその日時を指す時刻として送り、開き直すと同じ日時を見せる。「今日」は、その地域の日付が変わる時刻ちょうどに替わり、その直前までは替わらない',
    authority:
      '依頼者の決定（2027-01-02）「タイムゾーンは選べるようにしたいね」と、site-time.ts の説明',
    limits:
      '2026 年の 4 つの時間帯のすべての日の、昼の 12 時と日の変わり目。時計にない時刻と 2 回ある時刻の入力は site-time.test.ts で見る',
  },
  histories,
  label: ({ zone, day }) => `${zone}/${day}`,
  model: ({ zone, day }): Seen => ({
    entered: new Date(firstReach(`${day}T12:00`, zone)).toISOString(),
    shown: `${day}T12:00`,
    next: new Date(firstReach(`${nextOf(day)}T00:00`, zone)).toISOString(),
    lastDay: day,
  }),
  driver: async ({ zone, day }, observe) => {
    try {
      const entered = timeAt(`${day}T12:00`, zone);
      const next = nextDayStart(entered, zone);
      observe('欄の日時と日の変わり目', {
        entered: entered.toISOString(),
        shown: localTime(entered, zone),
        next: next.toISOString(),
        lastDay: dayIn(new Date(next.getTime() - 1), zone),
      });
    } catch (error) {
      observe('欄の日時と日の変わり目', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('欄の日時と日の変わり目', 'time', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '夏時間の日も、冬時間の差で送る',
      history: at('America/New_York', '2026-07-10'),
      law: 'time',
      corrupt: replaced({ entered: '2026-07-10T17:00:00.000Z' }),
    },
    {
      name: '1 日を 24 時間と決めて、日付の変わる時刻がずれる',
      history: at('America/New_York', '2026-03-08'),
      law: 'time',
      corrupt: replaced({ next: '2026-03-09T05:00:00.000Z' }),
    },
  ],
});
