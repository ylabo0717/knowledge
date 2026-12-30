import { describe, expect, it } from 'vitest';
import {
  meetsTimes,
  semanticConditionsOf,
  timesIn,
  timesInFilename,
  timesInLabel,
  timesInText,
} from './time-condition.js';

const show = (times: { unit: string; values: number[] }[]) =>
  times.map(({ unit, values }) => `${unit}:${values.join()}`);
const asked = (q: string) => show(semanticConditionsOf(q).times);
/** 日付か期間と言い切れない読み方には ? を付ける */
const written = (text: string) =>
  timesIn(text).map(({ unit, values, sure }) => `${unit}:${values.join()}${sure ? '' : '?'}`);

describe('semanticConditionsOf', () => {
  it('終わりの追記日・更新日は、日付の条件にも識別子にもしない（#252）', () => {
    for (const note of [
      '（2019年 4 月追記）',
      '(2019年４月追記)。',
      '（平成30年6月29日更新）',
      '【令和５年10月更新】',
      '（最終更新: 2024/04/01）',
      '(2024-04-01 更新)',
      '（2019年4月追記）（2020年5月更新）',
      '（2019年4月追記・2020年5月更新）',
    ]) {
      expect(semanticConditionsOf(`業務用のシステムも対象ですか？${note}`), note).toEqual({
        identifiers: [],
        times: [],
      });
    }
  });

  it('途中の更新日、括弧のない日付、版を選ぶ改訂の年は、条件に残す', () => {
    expect(asked('手順書（2024年10月更新）の変更点')).toEqual(['year:2024', 'month:10']);
    expect(asked('2024年10月更新')).toEqual(['year:2024', 'month:10']);
    expect(asked('就業規則（2024年改訂）')).toEqual(['year:2024']);
  });

  it('同じ種類の値は 1 つの条件にまとめ、1 桁の値は条件にしない', () => {
    expect(asked('離婚後200日と３００日、2024年04月1日')).toEqual(['days:200,300', 'year:2024']);
  });

  it('候補がいくつもある 1 桁の値（3時・5年度）は条件にせず、2 桁以上の値に決まるものは条件にする', () => {
    for (const q of ['3時の定例', '５年度の予算']) {
      expect(semanticConditionsOf(q).times, q).toEqual([]);
    }
    for (const [q, unit, value] of [
      ['10時の定例', 'hour', 22],
      ['午後3時の定例', 'hour', 15],
      ['30年度の予算', 'year', 2018],
      ['令和6年の予算', 'year', 2024],
    ] as const) {
      const [time] = semanticConditionsOf(q).times;
      expect(time?.unit, q).toBe(unit);
      expect(time?.values, q).toContain(value);
    }
  });

  it('2 桁の値のあとに、候補がいくつもある 1 桁の値が続いても、条件に残す', () => {
    expect(semanticConditionsOf('10時と3時の定例').times).toEqual([
      { unit: 'hour', values: [10, 22, 3, 15] },
    ]);
    const [year] = semanticConditionsOf('2024年と5年度の予算').times;
    expect(year).toMatchObject({ unit: 'year' });
    expect(year?.values).toEqual(expect.arrayContaining([2024, 2023]));
  });

  it('1 桁と 2 桁の値を並べた言葉は、どちらの値も条件に含める', () => {
    expect(asked('9月と10月の予定')).toEqual(['month:9,10']);
    expect(asked('10・11月の予定')).toEqual(['month:10,11']);
  });

  it('期間を、暦の日付のすぐ後ろでも読む', () => {
    for (const q of ['4月10日から180日以内の届出', '4月180日']) {
      expect(asked(q), q).toContain('days:180');
    }
    expect(written('1か月15日')).toEqual(['months:1', 'days:15', 'day:15?']);
    expect(written('4月10日、20日以内')).toContain('days:20');
    expect(asked('2024年と10年保存の書類')).toEqual(['year:2024', 'years:10']);
  });

  it('続く語の初めの文字が同じでも、別の語なら日付と読む', () => {
    for (const q of ['2024年収支', '2024年表彰式', '2024年4月20日報告書']) {
      expect(asked(q), q).toContain('year:2024');
      expect(semanticConditionsOf(q).identifiers, q).toEqual([]);
    }
  });

  it('日付の範囲の残りを、どのノートにもない識別子にしない', () => {
    for (const q of [
      '2024/04/01-2024/04/30 の売上',
      '2022年度〜2025年度の売上',
      '2022年以降の売上',
      '10〜20日の売上',
    ]) {
      expect(semanticConditionsOf(q), q).toEqual({ identifiers: [], times: [] });
    }
    expect(semanticConditionsOf('2024/04/01-30 の売上').identifiers).toEqual(['30']);
  });

  it('日付や期間と言い切れない数字は、識別子のまま残す', () => {
    for (const [q, identifiers] of [
      ['404 時の対応', ['404']],
      ['404日本語ページ', ['404']],
      ['ERR 500 分析', ['500']],
      ['42日次バッチ', ['42']],
      ['8911 年金', ['8911']],
      ['100分の20', ['100', '20']],
      ['100人以上', ['100']],
      ['審査システム改革 2018', ['2018']],
      ['2024.1 の変更', ['2024.1']],
      ['FY2024年', ['FY2024']],
      ['#12月', ['#12']],
      ['v1.20 年', ['v1.20']],
      ['PM2.5 と v1.2', ['PM2.5', 'v1.2']],
    ] as const) {
      expect(semanticConditionsOf(q), q).toEqual({ identifiers, times: [] });
    }
    expect(semanticConditionsOf('404、30分で復旧')).toEqual({
      identifiers: ['404'],
      times: [{ unit: 'minutes', values: [30] }],
    });
  });

  it('識別子と日付が混ざった言葉は、それぞれに分ける', () => {
    expect(semanticConditionsOf('2024年の ERR_42 の復旧と v1.2')).toEqual({
      identifiers: ['ERR_42', 'v1.2'],
      times: [{ unit: 'year', values: [2024] }],
    });
  });
});

describe('timesIn', () => {
  it('暦の年は、書き方と元号によらず西暦の値にする。元号のない年度は、その数字の年があるどの元号でもよい', () => {
    for (const text of ['2024年', '２０２４ 年度', '令和６年']) {
      expect(written(text), text).toEqual(['year:2024']);
    }
    for (const text of ['棚卸し 2024', '2024版']) {
      expect(written(text), text).toEqual(['year:2024?']);
    }
    expect(written('平成31年と令和元年')).toEqual(['year:2019', 'year:2019']);
    expect(written('昭和28年と平成28年')).toEqual(['year:1953', 'year:2016']);
    expect(written('30年度')).toEqual(['year:1897,1955,2018,2048']);
  });

  it('数字だけの日付を読む。日付になり得ない数字は読まない', () => {
    for (const text of ['2024/4/1', '2024-04-01', '２０２４/４/１']) {
      expect(written(text), text).toEqual(['year:2024', 'month:4', 'day:1']);
    }
    expect(written('2024.4.1')).toEqual(['year:2024?', 'month:4?', 'day:1?']);
    expect(written('2024/04')).toEqual(['year:2024?', 'month:4?']);
    expect(written('2024/04/01-2024/04/30')).toHaveLength(6);
    for (const text of [
      '上限は2000円',
      'ERR_2001 が出る',
      'port 2049',
      '24/7 で対応',
      '比率は 1/2',
      '2024/13/1',
      '1800-4',
    ]) {
      expect(written(text), text).toEqual([]);
    }
  });

  it('時点と長さを分け、別の語が続いても単位を読む', () => {
    expect(written('3月31日時点、4月10日付')).toEqual([
      'month:3',
      'day:31',
      'days:31?',
      'month:4',
      'day:10',
      'days:10?',
    ]);
    expect(written('10日程度、１８０日、1,180日')).toEqual([
      'days:10',
      'day:10?',
      'days:180',
      'days:1180',
    ]);
    expect(written('10年間、12か月、12週間、24時間')).toEqual([
      'years:10',
      'months:12',
      'weeks:12',
      'hours:24',
    ]);
    expect(written('15時30分45秒')).toEqual(['hour:15', 'minute:30', 'seconds:45']);
    expect(written('180.5日、30ページ')).toEqual([]);
  });

  it('並べた数は、最後の数の単位で読む', () => {
    expect(written('5,7,45日ごと')).toEqual(['days:5?', 'day:5?', 'days:7?', 'day:7?', 'days:45']);
    expect(written('10〜20時間')).toEqual(['hours:10', 'hours:20']);
  });

  it('「4月10日〜20日」の終わりも、暦の日と読む', () => {
    for (const text of ['4月10日〜20日', '4月10日から 20日', '4月10・20日']) {
      expect(written(text), text).toContain('day:20');
    }
  });

  it('URL とリンクの宛先の日付は読まない', () => {
    expect(written('[手順](https://example.com/2023/04/01/x)、](/a/2023/4/1) 2024年')).toEqual([
      'year:2024',
    ]);
  });

  // 並びの長さの上限がないと、本文の長さの 2 乗の手間がかかる。速さは time-condition.bench.ts で測る
  it('空白と並べた数は、上限までを 1 つの日付とみなす', () => {
    expect(written(`180${' '.repeat(5)}日`)).toContain('days:180');
    expect(written(`180${' '.repeat(6)}日`)).toEqual([]);
    const listed = timesIn(`${'40、'.repeat(30)}40日`);
    expect(listed).toHaveLength(21);
    expect(listed.at(-1)).toMatchObject({ unit: 'days', values: [40] });
  });

  it('桁区切りは、上限までを 1 つの数とみなす', () => {
    expect(written(`1${',111'.repeat(4)}日`)).toEqual(['days:1111111111111']);
    expect(written(`1${',111'.repeat(6)}日`)).not.toContain('days:1111111111111111111');
  });

  it('題の初めと終わりの年は、括弧がいくつ続いても読み、途中の年は言い切れないままにする', () => {
    const sure = (label: string) => timesInLabel(label).map((time) => time.sure);
    expect(sure(`${'('.repeat(1000)}2023 手順${')'.repeat(1000)}`)).toEqual([true]);
    expect(sure(`${'('.repeat(1000)}手順 2023版${')'.repeat(1000)}`)).toEqual([true]);
    expect(sure(`${'('.repeat(1000)}手順${' 2023'.repeat(1000)} 手順`)).toEqual(
      Array.from({ length: 1000 }, () => false),
    );
  });
});

describe('meetsTimes', () => {
  /** 言葉の条件に、この題と本文の節が合うか */
  const meets = (q: string, title: string, text: string) =>
    meetsTimes(semanticConditionsOf(q).times, [...timesInLabel(title), ...timesInText(text)]);

  it('ファイル名の年は、_ や - でつないでいても読む', () => {
    const { times } = semanticConditionsOf('2024年の議事録');
    for (const [filename, expected] of [
      ['議事録_2023年.docx', false],
      ['report_2023.pdf', false],
      ['report-2023.pdf', false],
      ['2023_報告.pdf', false],
      ['report-2024.pdf', true],
      ['report.pdf', true],
      ['Windows Server 2019.pdf', true],
    ] as const) {
      expect(meetsTimes(times, timesInFilename(filename)), filename).toBe(expected);
    }
  });

  it('範囲の間・時刻・書き足した日・名前の番号は、違う値を書いたとはみなさない', () => {
    for (const [q, title, text] of [
      ['2024年の料金表', '料金表', '2022年〜2025年の料金表'],
      ['2024年10月の料金表', '料金表', '2022年4月から2025年3月まで'],
      ['2024年の料金表', '料金表', '2022/4/1〜2025/3/31 の料金表'],
      ['2024年度の料金表', '料金表', '2022年度〜2025年度の料金表'],
      ['2024年の料金表', '料金表', '2022年以降の料金はこちら'],
      ['10月の予定', '予定', '4月〜翌3月の予定'],
      ['4月20日の受付', '受付', '4月10日（金）〜30日（木）'],
      ['90分の会議', '会議', '会議は1時間30分です'],
      ['18か月の保証', '保証', '1年6か月です'],
      ['30日間の研修', '研修', '研修は1日8時間です'],
      ['14日以内の届出', '届出', '受付は1日1回確認します'],
      ['15時の定例', '定例', '毎日午後3時に始めます'],
      ['2024年の出張費', '出張費', '作成日: 2023/4/1\n\n上限'],
      ['2024年の料金', '2000 GB プラン', '料金'],
      ['2024年の会員上限', '会員の上限 2000', '会員'],
      ['2024年の障害', '障害', '詳しくは https://a.jp/手順/2023/04/01 を見る'],
      ['15時の定例', '定例', '午後の定例は3時に始めます'],
      ['2024年の傾向', '傾向', '2020年代の傾向'],
      ['18か月勤務の有給', '有給', '6か月以上勤務した人'],
      ['2024年の出張費', '出張費', '**更新日**: 2023/4/1'],
      ['2024年の出張費', '出張費', '| 更新日時 | 2023/4/1 |'],
      ['30分で復旧する手順', '復旧', '定例は毎日15時45分。止まったら再起動する'],
      ['2024年の出張費の上限', '出張費', '上限は変わらない（2019年4月追記）'],
      ['12月の棚卸し', '棚卸し', '手順。最終更新: 2024/11/1'],
      ['2024年の更新プログラム', 'Windows Server 2019', '更新プログラムの当て方'],
      ['2024年のエラー', 'エラー 2001', '対処'],
    ] as const) {
      expect(meets(q, title, text), `${q} / ${title} / ${text}`).toBe(true);
    }
  });

  it('範囲や書き足した日に同じ値があれば合い、ほかに違う値があれば合わない', () => {
    expect(meets('2024年の料金表', '料金表 2023', '（2024年4月更新）')).toBe(true);
    expect(meets('2024年の料金表', '料金表 2023', '（2022年4月更新）')).toBe(false);
  });
});
