import { describe, expect, it } from 'vitest';
import { paraphrasesOf } from './paraphrase.js';

/** 言い換えた言葉だけを並べる */
const qs = (q: string, dictionary: string[][]) => paraphrasesOf(q, dictionary).map((p) => p.q);

describe('paraphrasesOf', () => {
  const zero = ['先頭の0が消える', '先頭ゼロが落ちる'];

  it('言葉にある言い方を、同じ組のほかの言い方に替えた言葉を提案する（組のどちらからでも）', () => {
    expect(paraphrasesOf('先頭の0が消える', [zero])).toEqual([
      { from: '先頭の0が消える', to: '先頭ゼロが落ちる', q: '先頭ゼロが落ちる' },
    ]);
    expect(paraphrasesOf('Excel 先頭ゼロが落ちる', [zero])).toEqual([
      { from: '先頭ゼロが落ちる', to: '先頭の0が消える', q: 'Excel 先頭の0が消える' },
    ]);
  });

  it('言葉の途中にある言い方も替え、ほかの文字はそのまま残す', () => {
    expect(qs('CSVで先頭の0が消える原因', [zero])).toEqual(['CSVで先頭ゼロが落ちる原因']);
  });

  it('辞書の組の順、組の中の言い方の順に並べる', () => {
    const login = ['ログイン', 'サインイン', 'ログオン'];
    expect(qs('ログインできない', [zero, login])).toEqual([
      'サインインできない',
      'ログオンできない',
    ]);
  });

  it('どの組の言い方も言葉になければ提案しない', () => {
    expect(paraphrasesOf('パスワードを忘れた', [zero])).toEqual([]);
    expect(paraphrasesOf('先頭の0が消える', [])).toEqual([]);
  });

  it('英字の大文字と小文字を区別せずに見つけ、見つけたところはすべて替える', () => {
    expect(qs('LOGIN と Login', [['login', 'サインイン']])).toEqual(['サインイン と サインイン']);
  });

  it('言い方の中の空白は、言葉の中のどの長さの空白にも当てはめる', () => {
    expect(qs('sign  in できない', [['sign in', 'ログイン']])).toEqual(['ログイン できない']);
  });

  it('記号はそのままの文字として探し、替える先の $ も文字のまま入れる', () => {
    expect(qs('C++ 入門', [['C++', 'シープラ']])).toEqual(['シープラ 入門']);
    expect(qs('料金', [['料金', '$& プラン']])).toEqual(['$& プラン']);
  });

  it('英数字で始まる・終わる言い方は、英数字の語の途中では替えない', () => {
    const db = ['DB', 'データベース'];
    expect(paraphrasesOf('MongoDB の設定', [db])).toEqual([]);
    expect(paraphrasesOf('DBA の仕事', [db])).toEqual([]);
    expect(qs('DB の設定', [db])).toEqual(['データベース の設定']);
    expect(qs('社内DBの設定', [db])).toEqual(['社内データベースの設定']);
  });

  describe('識別子（ERR_42 など）', () => {
    it('言葉の識別子は、言い換えた言葉にもそのまま残す（違う番号に替える組は提案しない）', () => {
      expect(paraphrasesOf('ERR_42 が出る', [['ERR_42', 'ERR_43']])).toEqual([]);
      expect(paraphrasesOf('v1.2 の手順', [['v1.2', 'v2.0']])).toEqual([]);
    });

    it('識別子の一部を替えると識別子が変わるので提案しない', () => {
      expect(paraphrasesOf('ERR_42', [['ERR', 'エラー']])).toEqual([]);
      expect(paraphrasesOf('ERR_42が出る', [['が出る', 'X1']])).toEqual([]);
    });

    it('識別子をそのまま残せば、ほかの語は言い換える', () => {
      expect(qs('ERR_42 エラー', [['エラー', '障害']])).toEqual(['ERR_42 障害']);
      expect(qs('ERR_42 ERR', [['ERR', 'エラー']])).toEqual(['ERR_42 エラー']);
    });

    it('識別子のない言葉を識別子に言い換えるのは提案する', () => {
      expect(qs('認証エラー', [['認証エラー', 'ERR_43']])).toEqual(['ERR_43']);
    });

    it('1 文字の数字は識別子とみなさず、言い方の一部として替える', () => {
      expect(qs('先頭の0が消える', [['0', 'ゼロ']])).toEqual(['先頭のゼロが消える']);
    });
  });

  it('同じ言葉になる提案は 1 つにし、英字の大文字と小文字だけが変わるものは出さない', () => {
    expect(
      qs('ログインできない', [
        ['ログイン', 'サインイン'],
        ['ログイン', 'サインイン'],
      ]),
    ).toEqual(['サインインできない']);
    expect(paraphrasesOf('login', [['login', 'Login']])).toEqual([]);
  });
});
