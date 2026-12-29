import { describe, expect, it } from 'vitest';
import {
  semanticConditionsOf,
  type TimeCondition,
  timeMentionPattern,
  timeValuePattern,
} from './time-condition.js';

const timesOf = (q: string) =>
  semanticConditionsOf(q).times.map((t) => `${t.unit}:${t.values.join()}`);
const writes = (pattern: string, text: string) => new RegExp(pattern, 'iu').test(text);

describe('semanticConditionsOf', () => {
  it('終わりの追記日・更新日は、日付の条件にも識別子にもしない（#252）', () => {
    for (const note of [
      '（2019年 4 月追記）',
      '(2019年４月追記)。',
      '（平成30年6月29日更新）',
      '【令和５年10月更新】',
      '（最終更新: 2024/04/01）',
      '(2024-04-01 更新)',
    ]) {
      expect(semanticConditionsOf(`業務用のシステムも対象ですか？${note}`), note).toEqual({
        identifiers: [],
        times: [],
      });
    }
  });

  it('途中の更新日、括弧のない日付、版を選ぶ改訂の年は、条件に残す', () => {
    expect(timesOf('手順書（2024年10月更新）の変更点')).toEqual(['year:2024', 'month:10']);
    expect(timesOf('2024年10月更新')).toEqual(['year:2024', 'month:10']);
    expect(timesOf('就業規則（2024年改訂）')).toEqual(['year:2024']);
  });

  it('日付と期間を、時点と長さに分ける。全角の数字と桁区切りは半角の数字にそろえる', () => {
    expect(timesOf('2024年と平成28年と30年度と30年6月')).toEqual(['year:2024,28,30,30']);
    expect(timesOf('10年間、12か月、１８０日、1,180日、12週間、24時間')).toEqual([
      'years:10',
      'months:12',
      'days:180,1180',
      'weeks:12',
      'hours:24',
    ]);
    expect(timesOf('12月10日 15時30分45秒')).toEqual([
      'month:12',
      'day:10',
      'hour:15',
      'minutes:30',
      'seconds:45',
    ]);
  });

  it('日付や期間に読めない数字と、別の語が続く数字は、識別子のまま残す', () => {
    for (const [q, identifiers] of [
      ['404 時の対応', ['404']],
      ['404日本語ページ', ['404']],
      ['ERR 500 分析', ['500']],
      ['42日次バッチ', ['42']],
      ['100分の20', ['100', '20']],
      ['100人以上', ['100']],
      ['FY2024年', ['FY2024']],
      ['#12月', ['#12']],
      ['v1.20 年', ['v1.20']],
      ['PM2.5 と v1.2', ['PM2.5', 'v1.2']],
    ] as const) {
      expect(semanticConditionsOf(q), q).toEqual({ identifiers, times: [] });
    }
  });

  it('識別子と日付が混ざった言葉は、それぞれに分ける', () => {
    expect(semanticConditionsOf('2024年の ERR_42 の復旧と v1.2')).toEqual({
      identifiers: ['ERR_42', 'v1.2'],
      times: [{ unit: 'year', values: ['2024'] }],
    });
  });
});

describe('timeMentionPattern', () => {
  const mentions = (unit: TimeCondition['unit'], text: string) =>
    writes(timeMentionPattern({ unit, values: [] }), text);

  it('年の書き方が違っても年とみなし、長さの年とは分ける', () => {
    for (const text of ['2023年', '棚卸し 2023', '2023/04', '令和元年', '令和５年', '5年度']) {
      expect(mentions('year', text), text).toBe(true);
    }
    expect(mentions('year', '保存期間は10年')).toBe(false);
    expect(mentions('years', '保存期間は10年')).toBe(true);
    expect(mentions('years', '2023年と平成 28年と30年度')).toBe(false);
  });

  it('月・日は、数字だけの日付も含める。長さとは分ける', () => {
    for (const unit of ['month', 'day'] as const) {
      expect(mentions(unit, '2023/4/1')).toBe(true);
      expect(mentions(unit, '2023-04-01')).toBe(true);
    }
    expect(mentions('month', '3か月')).toBe(false);
    expect(mentions('days', '4月10日')).toBe(false);
    expect(mentions('days', '180日')).toBe(true);
  });
});

describe('timeValuePattern', () => {
  it('桁区切りの有無は区別せず、ほかの数の一部には一致しない', () => {
    const value = timeValuePattern({ unit: 'days', values: ['1180'] });
    expect(writes(value, '1,180日')).toBe(true);
    expect(writes(value, '１，１８０日')).toBe(true);
    for (const text of ['11180日', '1,180,000日', '1180.5日', 'v1180']) {
      expect(writes(value, text), text).toBe(false);
    }
    for (const text of ['180人', '180 万円', '180年']) {
      expect(writes(timeValuePattern({ unit: 'days', values: ['180'] }), text), text).toBe(false);
    }
    for (const text of ['資料 2024', '2024/4/1', '2024版']) {
      expect(writes(timeValuePattern({ unit: 'year', values: ['2024'] }), text), text).toBe(true);
    }
    // 読点の代わりのカンマで並べた数は、桁区切りとみなさない
    expect(writes(timeValuePattern({ unit: 'days', values: ['28'] }), '5,7,14,28日')).toBe(true);
  });
});
