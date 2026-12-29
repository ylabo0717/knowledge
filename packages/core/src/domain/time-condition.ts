/**
 * おすすめの検索（match が hybrid）の言葉にある、日付・期間の読み分け。
 * 型番やエラーコード（identifier.ts）は、同じ文字がない節を使わない。日付と期間は、書いていないノートにも当てはまることが多いので、
 * 「違う値を書いたノートは使わない」という弱い条件にする。質問に付いた「（2019年4月追記）」は、質問の中身ではないので条件にしない。
 * 言葉とノートを同じ関数（timesIn）で読み、書き方（全角・桁区切り・和暦・2024/4/1）によらず値で比べる
 */

import { identifiersOf } from './identifier.js';

/** 値の種類。年は暦（2024年・平成28年・30年度）と長さ（10年）を分け、月・日・時・分も時点と長さを分ける */
type TimeUnit =
  | 'year'
  | 'years'
  | 'month'
  | 'months'
  | 'weeks'
  | 'day'
  | 'days'
  | 'hour'
  | 'hours'
  | 'minute'
  | 'minutes'
  | 'seconds';

/** 同じ種類の日付か期間。values のどれかと同じなら、同じ値とみなす。暦の年は西暦にそろえる */
export interface TimeCondition {
  unit: TimeUnit;
  values: number[];
}

/** 文字の中の日付か期間 1 つ */
export interface WrittenTime extends TimeCondition {
  start: number;
  end: number;
  /**
   * 日付か期間と言い切れるか。数字だけの「棚卸し 2023」・2024.4・「10、20日」の 10 や、「15日」を暦の 15 日とみるときは false。
   * 言い切れないものは、探す言葉では条件にせず（識別子のまま残す）、ノートでは「同じ値がある」とだけみて「違う値を書いた」とはみなさない
   */
  sure: boolean;
  /** 範囲の端か（「2022年〜2025年」）。間の値も指すので、探す言葉では条件にせず、ノートでは違う値を書いたとはみなさない */
  inRange: boolean;
}

/** 元号の、元年の前の年と、最後の年の数字 */
const ERAS: Record<string, { before: number; last: number }> = {
  明治: { before: 1867, last: 45 },
  大正: { before: 1911, last: 15 },
  昭和: { before: 1925, last: 64 },
  平成: { before: 1988, last: 31 },
  令和: { before: 2018, last: 99 },
};

const D = '[0-9０-９]';
const S = '[ \u3000]*';
const ERA = `(?:${Object.keys(ERAS).join('|')})`;
// 桁区切りと並べた数の個数に上限を置く。ないと、数の並んだ長い表やファイルで、数ごとに並びの終わりまで読み直す（2 乗の時間がかかる）
const NUMBER = `${D}+(?:[,，]${D}{3}){0,4}(?!${D}|[,，]${D}{3}(?!${D}))`;
/** 型番などの続きに読める数字を除く。識別子の境界（identifier.ts）に、全角の数字・#・/ を足したもの */
const START = '(?<![A-Za-z0-9_０-９#])(?<![A-Za-z0-9_０-９][.．/／-])';
/** 並べた数（5,7,14日・10〜20日）は、最後の数の単位で読む */
const LIST = `(?<list>(?:${NUMBER}${S}[〜～~、,，・]${S}){0,20})`;
/** 単位の文字で始まる別の語（日本・日次・時間・分析・100分の20・年金）は、単位とみなさない */
const UNIT = [
  '年(?![金齢賀]|収(?![支入])|表(?![彰示]))',
  '[かヶケカヵ箇]月',
  '月',
  '週間?',
  '日(?!本|時(?!点)|程(?!度)|報(?!告)|[付次曜常勤])',
  '時間',
  '時(?!刻)',
  `分(?![析類割解布岐散野]|の${D})`,
  '秒',
].join('|');
const WITH_UNIT = `${START}(?<era>${ERA}${S})?${LIST}(?<number>${NUMBER}|(?<=${ERA}${S})元)${S}(?<unit>${UNIT}|(?<=月${S}${D}+${S})日(?=付))`;
/** 2024/4/1・2024-04-01・2024.4。「2024/4/1-2024/4/30」の終わりの日付も読む */
const NUMERIC_DATE = `(?:${START}|(?<=${D}{4}[/／.．-]${D}{1,2}[/／.．-]${D}{1,2}-))(?<y>${D}{4})(?<separator>[/／.．-])(?<m>${D}{1,2})(?:\\k<separator>(?<d>${D}{1,2}))?(?![A-Za-z0-9_０-９])`;
/** 単位のない西暦（「棚卸し 2023」「2023版」）。金額や個数（¥2000・2000円）なら、年ではない */
const BARE_YEAR = `${START}(?<![¥￥$＄])(?<bare>${D}{4})(?![A-Za-z0-9_０-９]|[.．,，-]${D}|${S}[人円件個回歳名台冊条万億本頁ペ行字番号点株倍%％])`;
/** URL とリンクの宛先。中の日付は、ノートがいつのことかを表さないので読み飛ばす */
const URL = "(?:https?://|\\]\\()[!-'*-~]*";
const TIME = new RegExp(`${URL}|${NUMERIC_DATE}|${WITH_UNIT}|${BARE_YEAR}`, 'gu');
/** 並べた数の 1 つと、次の数との間の記号 */
const LISTED = new RegExp(`(${NUMBER})(${S}[〜～~、,，・]${S})`, 'gu');

const numberOf = (text: string): number =>
  text === '元' ? 1 : Number(text.normalize('NFKC').replaceAll(',', ''));

/** 元号のない和暦の年（30年度）は、その数字の年があるどの元号の年でもあり得る */
const yearsWithoutEra = (n: number): number[] =>
  Object.values(ERAS).flatMap(({ before, last }) => (n <= last ? [before + n] : []));

/** 範囲の間（〜・から）と、並べた値の間。後ろの値は、前の値と同じ月・元号・世紀のものと読む（「4月10日〜20日」「平成28年〜30年」） */
const RANGE = /^[ \u3000]*(?:[〜～~-]|から)[ \u3000]*$/u;
const SERIES = /^[ \u3000]*(?:[〜～~、,，・と-]|から|及び|または)[ \u3000]*$/u;
/** 後ろに続けば、暦の値ではなく長さ（「4月10日から20日以内」の 20日） */
const LENGTH = /^[ \u3000]*(?:間|以内|以上|以下|未満|前|後)/u;

/** 数字と単位の値。月や時刻になり得ない数（404時）なら undefined */
function timeOf(
  n: number,
  unit: string,
  {
    era,
    inMonth,
    inHour,
    century,
    after,
  }: {
    era: string;
    inMonth: boolean;
    inHour: boolean;
    /** 並べた前の値が西暦なら、その世紀の始まり */
    century: number | undefined;
    after: string;
  },
): TimeCondition | undefined {
  const one = (name: TimeUnit): TimeCondition => ({ unit: name, values: [n] });
  if (unit.startsWith('年')) {
    const known = ERAS[era];
    if (known !== undefined) return { unit: 'year', values: [known.before + n] };
    if (n >= 1868 && n < 2100) return one('year');
    if (century !== undefined && n < 100) return { unit: 'year', values: [century + n] };
    // 30年度・30年6月 は暦の年
    if (/^度|^[ \u3000]*[0-9０-９]+[ \u3000]*月/u.test(after)) {
      const values = yearsWithoutEra(n);
      return values.length === 0 ? undefined : { unit: 'year', values };
    }
    return n <= 100 ? one('years') : undefined;
  }
  if (unit === '月') return n <= 12 ? one('month') : undefined;
  if (unit.endsWith('月')) return one('months');
  if (unit.startsWith('週')) return one('weeks');
  if (unit === '日') {
    return one(inMonth && n <= 31 ? 'day' : 'days');
  }
  if (unit === '時') return n <= 24 ? one('hour') : undefined;
  if (unit === '時間') return one('hours');
  if (unit === '分') return one(inHour ? 'minute' : 'minutes');
  return one('seconds');
}

/** 暦か時刻か。そうでなければ長さ */
const isPoint = ({ unit }: TimeCondition) =>
  ['year', 'month', 'day', 'hour', 'minute'].includes(unit);

/**
 * 範囲（「2022年4月〜2025年3月」）の両端の日付に印を付ける。続けて書いた年・月・日は 1 つの日付とみて、範囲の記号の前後の日付の
 * どちらにも付ける
 */
function markRanges(text: string, times: WrittenTime[]): WrittenTime[] {
  /** 見ている日付の、times での始まり */
  let date = 0;
  for (const [i, time] of times.entries()) {
    const previous = times[i - 1];
    if (previous === undefined) continue;
    const gap = text.slice(previous.end, time.start);
    if (/^[ \u3000]*$/u.test(gap)) {
      time.inRange ||= previous.inRange;
      continue;
    }
    // 「4月10日から180日以内」の 180日 は、範囲の終わりではなく長さ
    if (RANGE.test(gap) && isPoint(times[date] ?? previous) === isPoint(time)) {
      for (const end of times.slice(date, i)) end.inRange = true;
      time.inRange = true;
    }
    date = i;
  }
  return times;
}

/** 文字の中の日付と期間を、出た順に読む */
export function timesIn(text: string): WrittenTime[] {
  const times: WrittenTime[] = [];
  /** 直前に読んだ、単位のある値（どの元号か分からない年は除く） */
  let last: { unit: TimeUnit; value: number; era: string; end: number } | undefined;
  for (const match of text.matchAll(TIME)) {
    const { y, m, d, separator, bare, list = '', number, unit = '' } = match.groups ?? {};
    const start = match.index;
    const end = start + match[0].length;
    if (bare !== undefined) {
      const n = numberOf(bare);
      // ポート番号やコードと取り違えないよう、ノートの年によくある範囲だけにする
      if (n >= 1950 && n < 2040)
        times.push({ unit: 'year', values: [n], start, end, sure: false, inRange: false });
    } else if (y !== undefined) {
      const [year, month, day] = [y, m, d].map((part) => numberOf(part ?? '0'));
      if (year === undefined || year < 1868 || year >= 2100) continue;
      if (!month || month > 12 || day === undefined || day > 31) continue;
      // 2024.4・2024-04 は版の番号かもしれない
      const at = {
        start,
        end,
        sure: d !== undefined && !/[.．]/u.test(separator ?? ''),
        inRange: false,
      };
      times.push(
        { unit: 'year', values: [year], ...at },
        { unit: 'month', values: [month], ...at },
      );
      if (d !== undefined) times.push({ unit: 'day', values: [day], ...at });
    } else if (number !== undefined) {
      const gap = last === undefined ? '' : text.slice(last.end, start);
      const after = text.slice(end);
      const previous = SERIES.test(gap) && !LENGTH.test(after) ? last : undefined;
      const era = match.groups?.era?.trim() ?? (previous?.unit === 'year' ? previous.era : '');
      const before = text.slice(Math.max(0, start - 6), start);
      const around = {
        era,
        inMonth: /(?<![かヶケカヵ箇])月[ \u3000]*$/u.test(before) || previous?.unit === 'day',
        inHour: /時[ \u3000]*$/u.test(before),
        century: previous?.unit === 'year' ? previous.value - (previous.value % 100) : undefined,
        after,
      };
      const listed = [...list.matchAll(LISTED)].map(([, item = '', joint = '']) => ({
        item,
        joint,
      }));
      // 「404、30分」の 404 は、期間とは限らない
      const listSure = listed.every(({ joint }) => /[〜～~・]/u.test(joint));
      const inRange = /[〜～~]/u.test(list);
      for (const { item, joint } of [...listed, { item: number, joint: '' }]) {
        const isLast = joint === '';
        const n = numberOf(item);
        const value = timeOf(n, unit, around);
        if (value === undefined) continue;
        const from = isLast && !listSure ? start + match[0].lastIndexOf(number) : start;
        const at = { start: from, end, sure: isLast || listSure, inRange };
        times.push({ ...value, ...at });
        // 月のない「15日」は暦の日とも長さとも読めるので、もう一方の読み方でも同じ値とみなす
        if (unit === '日' && n <= 31) {
          const other = value.unit === 'day' ? 'days' : 'day';
          times.push({ unit: other, values: [n], ...at, sure: false });
        }
        const [only, ...others] = value.values;
        if (only === undefined || others.length > 0) continue;
        last = { unit: value.unit, value: only, era, end };
      }
    }
  }
  return markRanges(text, times);
}

const DATE = `(?:(?:${ERA}${S})?(?:${D}{1,4}|元)${S}年(?:${S}${D}{1,2}${S}月(?:${S}${D}{1,2}${S}日)?)?度?|${D}{4}(?:[/／.．-]${D}{1,2}){1,2})`;
const NOTED = '(?:追記|更新|追加|掲載)';
const NOTE = `(?:${DATE}${S}に?${NOTED}|(?:最終)?${NOTED}日?${S}[:：]?${S}${DATE})`;
const NOTES = new RegExp(NOTE, 'gu');
/**
 * 質問の終わりの、いつ書き足したかの注記（「（2019年4月追記）」「【更新: 2024/4/1】」）。
 * 途中にあるもの（「手順（2024年4月更新）の変更点」）と、括弧のないもの、版を選ぶ「改訂」は、探したい対象かもしれないので除かない
 */
const TRAILING_NOTES = new RegExp(
  `(?:[（(【［[〔]${S}${NOTE}(?:${S}[・、,，]${S}${NOTE})*${S}[）)】］\\]〕]${S})+[\\s。．.、?？!！]*$`,
  'u',
);

/**
 * 探した言葉を、意味検索で節を絞る条件に読み分ける。identifiers は同じ文字のない節を使わない識別子、times は日付と期間。
 * 「離婚後200日と300日」のように同じ種類の値がいくつか並ぶ言葉では、どれか 1 つを書いたノートも答えになり得るので、種類ごとにまとめる。
 * 1 桁の数字だけの種類は、識別子（2 文字以上）と同じく条件にしない。埋め込む言葉と全文検索の言葉は変えない
 */
export function semanticConditionsOf(q: string): {
  identifiers: string[];
  times: TimeCondition[];
} {
  const text = q.replace(TRAILING_NOTES, '');
  const times = new Map<TimeUnit, number[]>();
  const identifiers: string[] = [];
  let from = 0;
  /** 日付を除いた残り。日付のすぐ後ろの記号（「2024/4/1-30」の -）は、前がなくなると識別子の一部に見えるので除く */
  const between = (to?: number) =>
    identifiersOf(text.slice(from, to).replace(from === 0 ? '' : /^[-./]+/u, ''));
  for (const { unit, values, start, end, sure, inRange } of timesIn(text)) {
    if (!sure) continue;
    identifiers.push(...between(start));
    from = end;
    if (!inRange) times.set(unit, [...(times.get(unit) ?? []), ...values]);
  }
  identifiers.push(...between());
  return {
    identifiers,
    times: [...times].flatMap(([unit, values]) =>
      values.some((value) => value >= 10) ? [{ unit, values }] : [],
    ),
  };
}

/** 節に書いた日付と期間。書き足した日（「（2019年4月追記）」「最終更新: 2024/11/1」）は、節がいつのことかを言い切るものではない */
function timesInText(text: string, times = timesIn(text)): WrittenTime[] {
  const notes = [...text.matchAll(NOTES)].map((m) => [m.index, m.index + m[0].length] as const);
  return times.map((time) =>
    notes.some(([start, end]) => time.start >= start && time.end <= end)
      ? { ...time, sure: false }
      : time,
  );
}

/** 番号のある名前（「Windows Server 2019」「エラー 2001」）の終わり */
const NAME_END = /(?:[A-Za-z]|エラー|コード|ポート|番号?)[ \u3000]*$/u;

/** 題や見出しの日付と期間。初めか終わりにある年（「棚卸し 2023」）は、名前の番号でなければ、その年のものと言い切れる */
function timesInLabel(label: string, afterName = false): WrittenTime[] {
  const times = timesIn(label).map((time): WrittenTime => {
    const before = label.slice(0, time.start);
    const atEdge =
      /^[\s（(【［[〔]*$/u.test(before) || /^版?[\s）)】］\]〕]*$/u.test(label.slice(time.end));
    const named = !afterName && NAME_END.test(before);
    return time.unit === 'year' && atEdge && !named ? { ...time, sure: true } : time;
  });
  return timesInText(label, times);
}

/** ファイル名は英字の名前が多いので（report_2023.pdf・report-2023.pdf）、英字の後ろの年も読む。拡張子は除く */
export const timesInFilename = (filename: string): WrittenTime[] =>
  timesInLabel(
    filename
      .replace(/\.[^.]*$/u, '')
      .replaceAll('_', ' ')
      .replace(/(?<=[A-Za-z])-(?=\d{4})/gu, ' '),
    true,
  );

/** 節の題・見出しの階層（labels）と本文（text）にある日付と期間 */
export const timesInSection = (labels: readonly string[], text: string): WrittenTime[] => [
  ...labels.flatMap((label) => timesInLabel(label)),
  ...timesInText(text),
];

/**
 * 節に書いた日付と期間（written。題・見出し・ファイル名のものも入れる）が条件に合うか。条件ごとに、同じ値があるか、
 * 同じ種類と言い切れる値がなければ合う。ほかの節にある値は、この節がいつのことかを表すとは限らないので見ない
 */
export const meetsTimes = (
  conditions: readonly TimeCondition[],
  written: readonly WrittenTime[],
): boolean =>
  conditions.every(({ unit, values }) => {
    const same = written.filter((time) => time.unit === unit);
    return (
      same.some((time) => time.values.some((value) => values.includes(value))) ||
      !same.some((time) => time.sure && !time.inRange)
    );
  });
