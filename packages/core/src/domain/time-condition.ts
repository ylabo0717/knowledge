/**
 * おすすめの検索（match が hybrid）の言葉にある、日付・期間の読み分け。
 * 型番やエラーコード（identifier.ts）は、同じ文字がない節を使わない。日付と期間は、書いていないノートにも当てはまることが多いので、
 * 「違う値を書いたノートは使わない」という弱い条件にする。質問に付いた「（2019年4月追記）」は、質問の中身ではないので条件にしない。
 * 言葉とノートを同じ関数（timesIn）で読み、書き方（全角・桁区切り・和暦・2024/4/1）によらず値で比べる
 */

import { identifiersOf } from './identifier.js';

/** 値の種類。年は暦（2024年・平成28年・30年度）と長さ（10年）を分け、月・日・時も時点と長さを分ける */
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

/** 同じ種類の日付か期間。values のどれかと同じなら、同じ値とみなす。暦の年は西暦にそろえる */
export interface TimeCondition {
  unit: TimeUnit;
  values: number[];
}

/** 文字の中の日付か期間 1 つ */
interface WrittenTime extends TimeCondition {
  start: number;
  end: number;
  /**
   * 日付か期間と言い切れるか。数字だけの「棚卸し 2023」・2024.4・「10〜20日」の 10 や、「15日」を暦の 15 日とみるときは false。
   * 言い切れないものは、探す言葉では条件にせず（識別子のまま残す）、ノートでは「同じ値がある」とだけみて「違う値を書いた」とはみなさない
   */
  sure: boolean;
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
  '年(?![金齢収賀表])',
  '[かヶケカヵ箇]月',
  '月',
  '週間?',
  '日(?!本|時(?!点)|程(?!度)|[付報次曜常勤])',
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
const NUMBERS = new RegExp(NUMBER, 'gu');

const numberOf = (text: string): number =>
  text === '元' ? 1 : Number(text.normalize('NFKC').replaceAll(',', ''));

/** 元号のない和暦の年（30年度）は、その数字の年があるどの元号の年でもあり得る */
const yearsWithoutEra = (n: number): number[] =>
  Object.values(ERAS).flatMap(({ before, last }) => (n <= last ? [before + n] : []));

/** 「4月10日〜20日」の、10日 と 20日 の間。後ろも暦の日と読む */
const DAY_TO_DAY = /^[ \u3000]*(?:[〜～~、,，・と-]|から|及び|または)[ \u3000]*$/u;

/** 数字と単位の値。月や時刻になり得ない数（404時）なら undefined */
function timeOf(
  n: number,
  unit: string,
  { era, inMonth, after }: { era: string; inMonth: boolean; after: string },
): TimeCondition | undefined {
  const one = (name: TimeUnit): TimeCondition => ({ unit: name, values: [n] });
  if (unit.startsWith('年')) {
    const known = ERAS[era];
    if (known !== undefined) return { unit: 'year', values: [known.before + n] };
    if (n >= 1868 && n < 2100) return one('year');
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
    if (!inMonth) return one('days');
    return n <= 31 ? one('day') : undefined;
  }
  if (unit === '時') return n <= 24 ? one('hour') : undefined;
  return one(unit === '時間' ? 'hours' : unit === '分' ? 'minutes' : 'seconds');
}

/** 文字の中の日付と期間を、出た順に読む */
export function timesIn(text: string): WrittenTime[] {
  const times: WrittenTime[] = [];
  /** 直前に読んだ暦の日の終わり */
  let dayEnd: number | undefined;
  for (const match of text.matchAll(TIME)) {
    const { y, m, d, separator, bare, era = '', list = '', number, unit = '' } = match.groups ?? {};
    const start = match.index;
    const end = start + match[0].length;
    if (bare !== undefined) {
      const n = numberOf(bare);
      // ポート番号やコードと取り違えないよう、ノートの年によくある範囲だけにする
      if (n >= 1950 && n < 2040) times.push({ unit: 'year', values: [n], start, end, sure: false });
    } else if (y !== undefined) {
      const [year, month, day] = [y, m, d].map((part) => numberOf(part ?? '0'));
      if (year === undefined || year < 1868 || year >= 2100) continue;
      if (!month || month > 12 || day === undefined || day > 31) continue;
      // 2024.4・2024-04 は版の番号かもしれない
      const at = { start, end, sure: d !== undefined && !/[.．]/u.test(separator ?? '') };
      times.push(
        { unit: 'year', values: [year], ...at },
        { unit: 'month', values: [month], ...at },
      );
      if (d !== undefined) times.push({ unit: 'day', values: [day], ...at });
    } else if (number !== undefined) {
      const inMonth =
        /月[ \u3000]*$/u.test(text.slice(Math.max(0, start - 5), start)) ||
        (dayEnd !== undefined && DAY_TO_DAY.test(text.slice(dayEnd, start)));
      const around = { era: era.trim(), inMonth, after: text.slice(end) };
      const listed = [...list.matchAll(NUMBERS)].map((item) => item[0]);
      for (const [i, written] of [...listed, number].entries()) {
        const n = numberOf(written);
        const value = timeOf(n, unit, around);
        if (value === undefined) continue;
        const last = i === listed.length;
        const from = last && i > 0 ? start + match[0].lastIndexOf(number) : start;
        times.push({ ...value, start: from, end, sure: last });
        if (value.unit === 'day') dayEnd = end;
        // 月のない「15日」は暦の日とも長さとも読めるので、もう一方の読み方でも同じ値とみなす
        if (unit === '日' && n <= 31) {
          const other = value.unit === 'day' ? 'days' : 'day';
          times.push({ unit: other, values: [n], start: from, end, sure: false });
        }
      }
    }
  }
  return times;
}

/** 題やファイル名の日付と期間。初めか終わりにある年（「棚卸し 2023」「2023_報告.pdf」）は、その年のものと言い切れる */
export const timesInLabel = (label: string): WrittenTime[] =>
  timesIn(label).map((time) =>
    time.unit === 'year' &&
    (/^[\s（(【［[〔]*$/u.test(label.slice(0, time.start)) ||
      /^版?[\s）)】］\]〕]*$/u.test(label.slice(time.end)))
      ? { ...time, sure: true }
      : time,
  );

/** ファイル名は、拡張子を除き、_ を語の切れ目とみて読む */
const timesInFilename = (filename: string) =>
  timesInLabel(filename.replace(/\.[^.]*$/u, '').replaceAll('_', ' '));

const DATE = `(?:(?:${ERA}${S})?(?:${D}+|元)${S}年(?:${S}${D}+${S}月(?:${S}${D}+${S}日)?)?度?|${D}{4}(?:[/／.．-]${D}{1,2}){1,2})`;
const NOTED = '(?:追記|更新|追加|掲載)';
const NOTE = `(?:${DATE}${S}に?${NOTED}|(?:最終)?${NOTED}日?${S}[:：]?${S}${DATE})`;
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
  for (const { unit, values, start, end, sure } of timesIn(text)) {
    if (!sure) continue;
    identifiers.push(...between(start));
    from = end;
    times.set(unit, [...(times.get(unit) ?? []), ...values]);
  }
  identifiers.push(...between());
  return {
    identifiers,
    times: [...times].flatMap(([unit, values]) =>
      values.some((value) => value >= 10) ? [{ unit, values }] : [],
    ),
  };
}

/**
 * 節が日付と期間の条件に合うか。条件ごとに、節に同じ値があるか、ノートのどこ（inNote）にも、同じ種類と言い切れる値がなければ合う。
 * ほかの節にだけ値があるノートは、その節がいつのことか分からないので使わない
 */
export const meetsTimes = (
  conditions: readonly TimeCondition[],
  inChunk: readonly TimeCondition[],
  inNote: readonly Pick<WrittenTime, 'unit' | 'sure'>[],
): boolean =>
  conditions.every(
    ({ unit, values }) =>
      inChunk.some((time) => time.unit === unit && time.values.some((v) => values.includes(v))) ||
      !inNote.some((time) => time.sure && time.unit === unit),
  );

/**
 * 添付ファイルの文字のうち、日付を読む長さ。意味検索の節は先頭の 6 万文字ほど（embedding.ts の ATTACHMENT_CHUNKS_MAX 個）からしか
 * 作らないので、200 万文字まで持てる文字を全部読んで検索を待たせない
 */
const ATTACHMENT_TIMES_MAX_LENGTH = 200_000;

/**
 * 添付ファイルの節（excerpt）が条件に合うかを調べる関数を作る。節がいくつあっても、ノートとファイルの文字は 1 回だけ読む。
 * 値はファイル名か節の文字で、書いていないことはノートの題と本文とファイルの文字全体でも確かめる。
 * 節は長い行の途中で切れることがあるので、節の値はファイルの文字全体にもある値だけを使う（1,800日 の途中で切れた 800日 を使わない）
 */
export function attachmentChecker(
  { title, body, filename, text }: { title: string; body: string; filename: string; text: string },
  conditions: readonly TimeCondition[],
): (excerpt: string) => boolean {
  if (conditions.length === 0) return () => true;
  const named = timesInFilename(filename);
  const whole = timesIn(text.slice(0, ATTACHMENT_TIMES_MAX_LENGTH));
  const everywhere = [...named, ...whole, ...timesInLabel(title), ...timesIn(body)];
  return (excerpt) => {
    const written = timesIn(excerpt).filter(({ unit, values }) =>
      whole.some((time) => time.unit === unit && time.values.join() === values.join()),
    );
    return meetsTimes(conditions, [...named, ...written], everywhere);
  };
}
