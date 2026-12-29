/**
 * おすすめの検索（match が hybrid）の言葉にある、日付・期間の数字の読み分け。
 * 型番やエラーコード（identifier.ts）は、同じ文字がない節を使わない。日付と期間は、書いていないノートにも当てはまることが多いので、
 * 「違う値を書いたノートは使わない」という弱い条件にする。質問に付いた「（2019年4月追記）」は、質問の中身ではないので条件にしない。
 * 迷う数字（404 時の対応・100分の20）は、違う番号を混ぜないよう識別子のままにする
 */

import { identifiersOf } from './identifier.js';

/** 数字の単位。年は暦（2024年・平成28年・30年度）と長さ（10年）を分け、月・日・時も時点と長さを分ける */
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
  | 'minutes'
  | 'seconds';

/**
 * 言葉にある同じ単位の日付か期間。values は半角の数字だけ（桁区切りは除く）。
 * 「離婚後200日と300日」のようにいくつか並ぶ言葉では、どれか 1 つを書いたノートも答えになり得るので、単位ごとにまとめる
 */
export interface TimeCondition {
  unit: TimeUnit;
  values: string[];
}

// ここの正規表現は、JavaScript の RegExp（iu）でも PostgreSQL の ~* でも同じ意味になる書き方だけを使う
const D = '[0-9０-９]';
const NUMBER = `${D}+(?:[,，]${D}{3})*`;
const SPACE = '[ \u3000]*';
const ERA = '(?:明治|大正|昭和|平成|令和)';
/** 数字の前と後ろに接すると、型番などの続きに読める文字。識別子の境界（identifier.ts）に、全角の数字と小数点を足したもの */
const NOT_AFTER_WORD = '(?<![A-Za-z0-9_０-９])(?<![A-Za-z0-9_０-９][.．#-])';
const NOT_BEFORE_WORD = '(?![A-Za-z0-9_０-９])(?![.．#-][A-Za-z0-9_０-９])';
/** 2024/4/1・2024-04-01・4/1 のような、単位のない日付 */
const NUMERIC_DATE = `(?:(?:19|20|１９|２０)${D}{2}[/／.．-]${D}{1,2}|${D}{1,2}[/／]${D}{1,2})(?!${D})`;
/** 暦の年とわかる、年のあとの続き（30年度・30年6月） */
const CALENDAR_YEAR_TAIL = `年(?=度|${SPACE}${D}+${SPACE}月)`;
/** 日・時・分のうち、別の語の始まりのもの（日本語・日次・時間・分析・100分の20）を除く */
const DAY = '日(?![本時付程報次曜常勤])';
const HOUR = '時(?!間)';
const MINUTE = `分(?![析類割解布岐散野]|の${D})`;
const MONTHS = '[かヶケカヵ箇]月';

/** その単位の値を（値を問わず）書いているところの正規表現 */
const MENTIONS: Record<TimeUnit, string> = {
  // 「棚卸し 2023」のように年を付けない書き方もあるので、4 桁の西暦に読める数字も年とみなす
  year: `${ERA}${SPACE}(?:${D}+|元)${SPACE}年|(?<!${D})(?:19|20|１９|２０)${D}{2}(?!${D})|(?:${D}|元)${SPACE}${CALENDAR_YEAR_TAIL}`,
  years: `(?<!${ERA}${SPACE})(?<!${D})${D}{1,3}${SPACE}年(?!度|${SPACE}${D}+${SPACE}月)`,
  month: `${D}${SPACE}月|${NUMERIC_DATE}`,
  months: `${D}${SPACE}${MONTHS}`,
  weeks: `${D}${SPACE}週`,
  day: `月${SPACE}${D}+${SPACE}日|${NUMERIC_DATE}`,
  days: `(?<!月${SPACE})(?<!${D})${NUMBER}${SPACE}${DAY}`,
  hour: `${D}${SPACE}${HOUR}|${D}[:：]${D}{2}`,
  hours: `${D}${SPACE}時間`,
  minutes: `${D}${SPACE}${MINUTE}`,
  seconds: `${D}${SPACE}秒`,
};

/**
 * 質問の終わりの、いつ書き足したかの注記（「（2019年4月追記）」「【更新: 2024/4/1】」）。
 * 途中にあるもの（「手順（2024年4月更新）の変更点」）と、括弧のないもの、版を選ぶ「改訂」は、探したい対象かもしれないので除かない
 */
const DATE = `(?:(?:${ERA}${SPACE})?(?:${D}+|元)${SPACE}年(?:${SPACE}${D}+${SPACE}月(?:${SPACE}${D}+${SPACE}日)?)?度?|${D}{4}(?:[/／.．-]${D}{1,2}){1,2})`;
const NOTED = '(?:追記|更新|追加|掲載)';
const TRAILING_NOTE = new RegExp(
  `[（(【［[〔]${SPACE}(?:${DATE}${SPACE}に?${NOTED}|(?:最終)?${NOTED}日?${SPACE}[:：]?${SPACE}${DATE})${SPACE}[）)】］\\]〕][\\s。．.、?？!！]*$`,
  'u',
);

/** 数字のすぐあとに付く、その単位の書き方 */
const SUFFIXES: Record<TimeUnit, string> = {
  year: '年',
  years: '年',
  month: '月',
  months: MONTHS,
  weeks: '週',
  day: '日',
  days: '日',
  hour: '時',
  hours: '時間',
  minutes: '分',
  seconds: '秒',
};

/** 数を数える文字。別の単位の値（180人・180万円）を、同じ数の 180日 とみなさないために使う */
const COUNTER = '[年月日時分秒週か人円件個回歳名台冊条万億%％]';

/** 1 桁の数字は、いままでの識別子（2 文字以上）と同じく条件にしない */
const TIME = new RegExp(
  `(?<![A-Za-z0-9_０-９.．#-])(?<era>${ERA}${SPACE})?(?<number>${NUMBER})${SPACE}(?:(?<calendar>${CALENDAR_YEAR_TAIL})|(?<unit>年|${MONTHS}|月|週間|時間|${DAY}|${HOUR}|${MINUTE}|秒))`,
  'gu',
);

/** 月より後ろの日か（12月10日） */
const AFTER_MONTH = new RegExp(`月${SPACE}$`, 'u');

/** 数字と単位から、日付か期間の条件を作る。時刻や日付になり得ない数（404時）は undefined */
function unitOf(match: RegExpExecArray, digits: string): TimeUnit | undefined {
  const { era, calendar, unit } = match.groups ?? {};
  const n = Number(digits);
  if (calendar !== undefined) return 'year';
  switch (unit) {
    case '年':
      return era !== undefined || /^(?:19|20)\d{2}$/.test(digits)
        ? 'year'
        : n <= 100
          ? 'years'
          : undefined;
    case '月':
      return n <= 12 ? 'month' : undefined;
    case '週間':
      return 'weeks';
    case '日':
      if (!AFTER_MONTH.test(match.input.slice(0, match.index))) return 'days';
      return n <= 31 ? 'day' : undefined;
    case '時間':
      return 'hours';
    case '時':
      return n <= 24 ? 'hour' : undefined;
    case '分':
      return 'minutes';
    case '秒':
      return 'seconds';
    default:
      return 'months';
  }
}

/**
 * 探した言葉を、意味検索で節を絞る条件に読み分ける。identifiers は同じ文字のない節を使わない識別子、times は日付と期間。
 * 埋め込む言葉と全文検索の言葉は変えない
 */
export function semanticConditionsOf(q: string): {
  identifiers: string[];
  times: TimeCondition[];
} {
  const times = new Map<TimeUnit, string[]>();
  const rest = q.replace(TRAILING_NOTE, '');
  const identifiers: string[] = [];
  let from = 0;
  for (const match of rest.matchAll(TIME)) {
    const digits = (match.groups?.number ?? '').normalize('NFKC').replaceAll(',', '');
    const unit = unitOf(match, digits);
    if (unit === undefined) continue;
    identifiers.push(...identifiersOf(rest.slice(from, match.index)));
    from = match.index + match[0].length;
    if (digits.length >= 2) times.set(unit, [...(times.get(unit) ?? []), digits]);
  }
  identifiers.push(...identifiersOf(rest.slice(from)));
  return { identifiers, times: [...times].map(([unit, values]) => ({ unit, values })) };
}

/**
 * どれか 1 つと同じ値の正規表現。全角と半角、桁区切りの有無を区別せず、ほかの数の一部（180日 と 1800日・1,180日）と別の単位の値（180人）には一致しない。
 * 単位のない数（2024/4/1 の 2024、「資料 2024」）には一致する
 */
export function timeValuePattern({ unit, values }: TimeCondition): string {
  return `(?:${values.map((digits) => valuePattern(unit, digits)).join('|')})`;
}

function valuePattern(unit: TimeUnit, digits: string): string {
  const body = [...digits]
    .map((digit, i) => {
      const wide = String.fromCharCode(digit.charCodeAt(0) + 0xfee0);
      const comma = i > 0 && (digits.length - i) % 3 === 0 ? '[,，]?' : '';
      return `${comma}[${digit}${wide}]`;
    })
    .join('');
  const grouped = digits.length === 3 ? `(?<!${D}[,，])` : '';
  return `${grouped}${NOT_AFTER_WORD}${body}${NOT_BEFORE_WORD}(?![,，]${D}{3})(?!${SPACE}(?!${SUFFIXES[unit]})${COUNTER})`;
}

/** 同じ単位の値を書いているところの正規表現 */
export const timeMentionPattern = ({ unit }: TimeCondition): string => MENTIONS[unit];

/**
 * 節が日付か期間の条件に合うか。節に指定した値のどれかがあるか、ノートのどこにも同じ単位の値がなければ合う。
 * ほかの節にだけ値があるノートは、その節がいつのことか分からないので使わない
 */
export const meetsTime = (
  time: TimeCondition,
  inChunk: (pattern: string) => boolean,
  texts: readonly string[],
): boolean => {
  if (inChunk(timeValuePattern(time))) return true;
  const mention = new RegExp(timeMentionPattern(time), 'iu');
  return !texts.some((text) => mention.test(text));
};
