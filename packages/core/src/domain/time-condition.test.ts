import { describe, expect, it } from 'vitest';
import { attachmentChecker, semanticConditionsOf, timesIn } from './time-condition.js';

const show = (times: { unit: string; values: number[] }[]) =>
  times.map(({ unit, values }) => `${unit}:${values.join()}`);
const asked = (q: string) => show(semanticConditionsOf(q).times);
const written = (text: string) => show(timesIn(text));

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
    for (const text of ['2024年', '２０２４ 年度', '令和６年', '棚卸し 2024', '2024版']) {
      expect(written(text), text).toEqual(['year:2024']);
    }
    expect(written('平成31年と令和元年')).toEqual(['year:2019', 'year:2019']);
    expect(written('昭和28年と平成28年')).toEqual(['year:1953', 'year:2016']);
    expect(written('30年度')).toEqual(['year:1897,1955,2018,2048']);
  });

  it('数字だけの日付を読む。日付になり得ない数字は読まない', () => {
    for (const text of ['2024/4/1', '2024-04-01', '２０２４．４．１']) {
      expect(written(text), text).toEqual(['year:2024', 'month:4', 'day:1']);
    }
    expect(written('2024/04')).toEqual(['year:2024', 'month:4']);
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
    expect(written('3月31日時点、4月10日付')).toEqual(['month:3', 'day:31', 'month:4', 'day:10']);
    expect(written('10日程度、１８０日、1,180日')).toEqual(['days:10', 'days:180', 'days:1180']);
    expect(written('10年間、12か月、12週間、24時間')).toEqual([
      'years:10',
      'months:12',
      'weeks:12',
      'hours:24',
    ]);
    expect(written('15時30分45秒')).toEqual(['hour:15', 'minutes:30', 'seconds:45']);
    expect(written('180.5日、30ページ')).toEqual([]);
  });

  it('並べた数は、最後の数の単位で読む', () => {
    expect(written('5,7,14,28日ごと')).toEqual(['days:5', 'days:7', 'days:14', 'days:28']);
    expect(written('10〜20日')).toEqual(['days:10', 'days:20']);
  });

  it('同じ文字がどれだけ続いても、読み終える', () => {
    for (const text of ['1,'.repeat(5000), '1 '.repeat(5000), '9'.repeat(10000)]) {
      expect(timesIn(text)).toEqual([]);
    }
  });
});

describe('attachmentChecker', () => {
  it('長い行の途中で切れた節の値は、ファイルの文字全体にもなければ使わない', () => {
    const file = { title: '資料', body: '', filename: 'a.docx', text: '保存は1,800日まで' };
    const meets = (value: number, excerpt: string) =>
      attachmentChecker(file, [{ unit: 'days', values: [value] }])(excerpt);
    expect(meets(800, '800日まで')).toBe(false);
    expect(meets(1800, '保存は1,800日まで')).toBe(true);
  });
});
