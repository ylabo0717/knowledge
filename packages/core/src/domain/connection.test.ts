import { describe, expect, it } from 'vitest';
import { CONNECTION_CODES_MAX, connectionReasonsFrom, mentionsIn } from './connection.js';

/** 本文全体での言及を、題の候補とコードの文字だけにする */
const mentioned = (body: string) => {
  const { titles, codes, codesOmitted } = mentionsIn(body, { start: 0, end: body.length });
  return {
    titles: [...titles.keys()],
    codes: codes.map((code) => code.text),
    codesOmitted,
  };
};

describe('mentionsIn の、かぎ括弧の中の文字', () => {
  it('「」と『』の中の文字を、前後の空白を除いて出た順に取り出し、同じ文字は最初の位置だけにする', () => {
    const body =
      '『出荷の手順』と「 ERR_42 二重送信エラーの対処 」を読む。\nもう一度「出荷の手順」。';
    expect([...mentionsIn(body, { start: 0, end: body.length }).titles]).toEqual([
      ['出荷の手順', 0],
      ['ERR_42 二重送信エラーの対処', body.indexOf('「')],
    ]);
  });

  it('入れ子は内も外も取り出す', () => {
    expect(new Set(mentioned('「『出荷の手順』の補足」と『「設計」の「方針」』').titles)).toEqual(
      new Set(['『出荷の手順』の補足', '出荷の手順', '「設計」の「方針」', '設計', '方針']),
    );
  });

  it('空の括弧、閉じていない括弧、行をまたぐ括弧は取り出さない。閉じ忘れがあっても、内側で閉じた括弧は取り出す', () => {
    expect(mentioned('「」と「 」と 」余り「閉じない\n次の行」').titles).toEqual([]);
    expect(mentioned('「閉じ忘れ 「設計の方針」 を読む').titles).toEqual(['設計の方針']);
  });

  it('画面に出ないところ（リンクの行き先の題・コメント・参照の定義）は取り出さず、コードの中は取り出す', () => {
    const body = [
      '[手順](https://example.com "「リンクの題」") と <!-- 「コメント」 --> と `「コード」`',
      '',
      '[ref]: https://example.com "「定義」"',
      '',
      '```',
      '「ブロック」',
      '```',
    ].join('\n');
    expect(mentioned(body).titles).toEqual(['コード', 'ブロック']);
  });

  it('題になりえない長い文字は取り出さない（入れ子を深くしても、取り出す文字の量は本文の長さに比例する）', () => {
    const title = 'あ'.repeat(200);
    expect(mentioned(`「${title}」「${title}い」`).titles).toEqual([title]);
    const depth = 50_000;
    // 外側の 49,900 段は 200 文字を超える
    expect(mentioned('「'.repeat(depth) + '」'.repeat(depth)).titles).toHaveLength(100);
  });
});

describe('connectionReasonsFrom の根拠の文', () => {
  it.each([
    ['前に「 **重要**」と *書いた*', '前に「 **重要**」と 書いた'],
    ['前に「**重要**」と *書いた*', '前に「**重要**」と 書いた'],
  ])('%s は、題に入っている記号だけを残す', (body, expected) => {
    const published = (id: string, text: string) => ({
      id,
      revision: 1,
      body: text,
      headings: [],
      tags: [],
    });
    const [reason] = connectionReasonsFrom(
      published('a', body),
      mentionsIn(body, { start: 0, end: body.length }),
    )({ ...published('b', ''), title: '**重要**' }, false);
    expect(reason?.evidence?.text).toBe(expected);
  });
});

describe('mentionsIn の、エラーコード', () => {
  it('数字が 64 桁を超えるものはエラーコードとみなさない（検索の索引に入る長さにする）', () => {
    const longest = `ERR_${'9'.repeat(64)}`;
    expect(mentioned(`${longest} ${longest}9`).codes).toEqual([longest]);
  });

  it('ERR_数字 を識別子全体で、英字の大小を問わずに取り出し、同じコードは最初の表記だけにする', () => {
    expect(mentioned('err_42 と ERR_42、ERR_420。ERR_43（タイムアウト）').codes).toEqual([
      'err_42',
      'ERR_420',
      'ERR_43',
    ]);
  });

  it('ほかの識別子の一部と、数字でないコードは取り出さない', () => {
    expect(
      mentioned('XERR_42 ERR_42A ERR_42-1 x.ERR_42 ERR_42.5 ERR_TIMEOUT ERR_ HTTP_404'),
    ).toEqual({ titles: [], codes: [], codesOmitted: false });
  });

  it('画面に出ないところにだけあるコードは取り出さない', () => {
    expect(mentioned('[手順](/files/ERR_42) <!-- ERR_43 --> `ERR_44`').codes).toEqual(['ERR_44']);
  });

  it(`出た順に ${CONNECTION_CODES_MAX} 個まで取り出し、超えたら codesOmitted を真にする`, () => {
    const codes = Array.from({ length: CONNECTION_CODES_MAX + 1 }, (_, i) => `ERR_${100 + i}`);
    const within = codes.slice(0, CONNECTION_CODES_MAX);
    // 重ねて書いたコードは数えない
    expect(mentioned([...within, ...within].join(' '))).toMatchObject({
      codes: within,
      codesOmitted: false,
    });
    expect(mentioned(codes.join(' '))).toMatchObject({ codes: within, codesOmitted: true });
  });
});

describe('mentionsIn の範囲', () => {
  it('範囲の中だけを調べ、位置は本文の先頭から数える', () => {
    const body = '「前」 ERR_1\n\n## 節\n「中」 ERR_2\n\n## 次\n「後」 ERR_3';
    const start = body.indexOf('## 節');
    expect(mentionsIn(body, { start, end: body.indexOf('## 次') })).toEqual({
      titles: new Map([['中', body.indexOf('「中')]]),
      codes: [{ text: 'ERR_2', at: body.indexOf('ERR_2') }],
      codesOmitted: false,
    });
  });
});
