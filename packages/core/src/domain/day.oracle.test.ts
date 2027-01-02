import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { dayAt, startOfDay, timeAt } from './day.js';

const MINUTE = 60_000;
const HALF_HOUR = 30 * MINUTE;
const DAY = 48 * HALF_HOUR;

/** 2026 年の、UTC との差（分）と、差が変わる時刻。製品のコードと別に、公表されている切り替えの日時から書いた */
const OFFSETS: Record<string, [from: string, minutes: number][]> = {
  'Asia/Tokyo': [['2025-01-01T00:00Z', 540]],
  'Asia/Kolkata': [['2025-01-01T00:00Z', 330]],
  'Pacific/Kiritimati': [['2025-01-01T00:00Z', 840]],
  'America/New_York': [
    ['2025-11-02T06:00Z', -300],
    ['2026-03-08T07:00Z', -240],
    ['2026-11-01T06:00Z', -300],
  ],
  // 南半球は年末年始が夏時間で、ロード・ハウ島は 30 分だけ進める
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

const ZONES = Object.keys(OFFSETS);
const DAYS = Array.from({ length: 365 }, (_, i) =>
  new Date(Date.parse('2026-01-01T00:00Z') + i * DAY).toISOString().slice(0, 10),
);
const histories = ZONES.flatMap((zone) => DAYS.map((day) => ({ zone, day })));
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

type Seen = { start: string; before: string; first: string; last: string; noon: string };
const replaced = (seen: Partial<Seen>) => (trace: readonly Observation[]) =>
  trace.map((o) => ({ ...o, value: { ...(o.value as Seen), ...seen } }));

oracleProperty({
  id: 'site-day',
  owns: ['src/domain/day.ts#dayAt', 'src/domain/day.ts#startOfDay', 'src/domain/day.ts#timeAt'],
  law: {
    statement:
      'どの時間帯でも、暦の日は切れ目も重なりもなく続く。日の始まりは、その地域の時計がその日を初めて指す時刻で、直前の瞬間は前の日、直後からはその日。昼の 12 時は、時計が 12 時を指す時刻',
    authority: '依頼者の決定（2027-01-02）「タイムゾーンは選べるようにしたいね」と、day.ts の説明',
    limits:
      '2026 年の 6 つの時間帯のすべての日。1 日を丸ごと飛ばす地域（過去に例がある）と、時計にない時刻の入力は day.test.ts で見る。SQL で数える日は、接続口の共通テストで見る。',
  },
  histories,
  label: ({ zone, day }) => `${zone}/${day}`,
  model: ({ zone, day }): Seen => {
    const start = firstReach(`${day}T00:00`, zone);
    return {
      start: new Date(start).toISOString(),
      before: clockOf(start - 1, zone).slice(0, 10),
      first: day,
      last: day,
      noon: new Date(firstReach(`${day}T12:00`, zone)).toISOString(),
    };
  },
  driver: async ({ zone, day }, observe) => {
    try {
      const start = startOfDay(day, zone);
      const next = new Date(Date.parse(`${day}T00:00Z`) + DAY).toISOString().slice(0, 10);
      observe('日の始まりと終わり', {
        start: start.toISOString(),
        before: dayAt(new Date(start.getTime() - 1), zone),
        first: dayAt(start, zone),
        last: dayAt(new Date(startOfDay(next, zone).getTime() - 1), zone),
        noon: timeAt(`${day}T12:00`, zone).toISOString(),
      });
    } catch (error) {
      observe('日の始まりと終わり', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('日の始まりと終わり', 'day', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '夏時間の日も、冬時間の差で始まりを決める',
      history: at('America/New_York', '2026-07-10'),
      law: 'day',
      corrupt: replaced({ start: '2026-07-10T05:00:00.000Z' }),
    },
    {
      name: '0 時が 2 回ある日に、遅いほうから始める',
      history: at('America/Havana', '2026-11-01'),
      law: 'day',
      corrupt: replaced({ start: '2026-11-01T05:00:00.000Z' }),
    },
    {
      name: '日の終わりが、次の日に入る',
      history: at('Asia/Tokyo', '2026-12-31'),
      law: 'day',
      corrupt: replaced({ last: '2027-01-01' }),
    },
  ],
});
