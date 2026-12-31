import { describe, expect, it } from 'vitest';
import { askedFactOf, writesFact } from './asked-fact.js';

/** 言葉が求めている事実を、節の文字が書いているか。事実を求めていない言葉なら undefined */
const answers = (q: string, text: string) => {
  const asked = askedFactOf(q);
  return asked && writesFact(asked, text);
};

describe('askedFactOf', () => {
  it.each([
    ['山田花子はいつ生まれた？', 'birth'],
    ['山田花子の生年月日は？', 'birth'],
    ['山田花子が亡くなったのはいつですか', 'death'],
    ['この機能を廃止したのはいつですか？', 'past'],
    ['会社はいつ設立されましたか', 'past'],
    ['会議室の面積はどれくらい？', 'area'],
    ['アップロードできるサイズの上限は？', 'maximum'],
    ['パスワードは最大で何文字ですか', 'maximum'],
    ['パスワードの最小文字数は？', 'minimum'],
    ['Node.js のバージョンはいくつ？', 'version'],
    ['どのバージョンで動きますか？', 'version'],
  ])('%s は %s を尋ねている', (q, kind) => {
    expect(askedFactOf(q)?.kind).toBe(kind);
  });

  it.each([
    '生年月日の入力欄を直す',
    '山田花子はどこで生まれた？',
    'アップロードの手順',
    '上限を超えたときの対処',
    '日本で最大の湖はどこ？',
    'バージョンを上げる手順',
    '定例会議はいつ？',
    'いつまでに提出しますか？',
    'いつでも変更できますか？',
    'いつもお世話になりました',
    '移行に何年かかった？',
    '締め切りはいつだ',
    '次の会議はいつになった？',
    'アップロードの上限と下限は？',
    '山田花子の生年と没年は？',
    '上限引き上げの申請手順',
    '手順書の英語版は？',
    '',
  ])('%s は、決まった事実を尋ねていないので読まない', (q) => {
    expect(askedFactOf(q)).toBeUndefined();
  });
});

describe('writesFact', () => {
  it('生まれた年を尋ねたら、その人の生まれた年を書いた節だけを使う', () => {
    const q = '山田花子はいつ生まれた？';
    expect(answers(q, '山田花子は1950年4月2日に京都で生まれた。')).toBe(true);
    expect(answers(q, '山田 花子（1950年 - 2020年）は、日本の作家。')).toBe(true);
    expect(answers(q, '山田花子\n生年: １９５０年')).toBe(true);
    expect(answers(q, '山田花子です。5月3日生まれです。')).toBe(true);
    expect(answers(q, '山田花子は京都で生まれた。')).toBe(false);
    expect(answers(q, '山田花子は京都で生まれた。1980年に本を出した。')).toBe(false);
    expect(answers(q, '佐藤次郎は1950年に生まれた。')).toBe(false);
  });

  it.each([
    ['山田花子はいつ生まれた？', '山田花子\n生年: 1950'],
    ['山田花子はいつ生まれた？', '山田花子（1950〜2020）は作家'],
    ['山田花子はいつ生まれた？', '山田花子\n誕生日\n1950年4月2日'],
    ['作家で京都出身の山田花子はいつ生まれた？', '山田花子は1950年に生まれた'],
    ['山田花子の妹はいつ生まれた？', '佐藤次郎は1950年に生まれた'],
    ['織田信長はいつ生まれた？', '信長は1534年に生まれた'],
    ['Ruby はいつ生まれた？', 'Ruby は1995年に公開された'],
    ['クレオパトラはいつ亡くなった？', 'クレオパトラは紀元前30年に亡くなった'],
    ['山田花子はいつ亡くなった？', '山田花子の命日は5月3日'],
    ['機能を廃止したのはいつ？', '3日前に廃止'],
    ['機能を廃止したのはいつ？', '3Q に廃止'],
    ['機能を廃止したのはいつ？', 'May 2024 に廃止'],
    ['東京都の面積は？', '東京の広さは 2194 km2'],
    ['2020年の会議室の面積は？', '会議室は30平米'],
    ['会議室の面積は？', '会議室は6帖'],
    ['Java のバージョンは？', '| バージョン | 17 |'],
    ['アップロードの上限は？', '最低限の情報を書く'],
  ])('%s の答えは「%s」のような書き方でも使う', (q, text) => {
    expect(answers(q, text)).toBe(true);
  });

  it('上限と下限は、反対の値だけを書いた節だけを外す', () => {
    const q = 'アップロードの上限は？';
    expect(answers(q, '上限は20MB、下限は1KB')).toBe(true);
    expect(answers(q, '20MB まで送れる')).toBe(true);
    expect(answers(q, '送れる大きさは決まっている')).toBe(true);
    expect(answers(q, '下限は1KB')).toBe(false);
    expect(answers('アップロードの下限は？', '上限は20MB')).toBe(false);
    expect(answers('アップロードの下限は？', '1KB 以上。上限は20MB')).toBe(true);
  });

  it('時期・面積・バージョンは、その書き方のない節を外す', () => {
    expect(answers('機能を廃止したのはいつ？', '昨年の春に廃止した')).toBe(true);
    for (const when of [
      '4/1 に廃止した',
      '15:30 に廃止した',
      '先週の月曜日に廃止した',
      'v2.1 で廃止した',
    ]) {
      expect(answers('機能を廃止したのはいつ？', when)).toBe(true);
    }
    expect(answers('機能を廃止したのはいつ？', '使われないので廃止した')).toBe(false);
    expect(answers('会議室の面積は？', '会議室は 30 ㎡')).toBe(true);
    expect(answers('会議室の面積は？', '会議室は 2 階にある')).toBe(false);
    expect(answers('DB のバージョンは？', 'DB は 16.2 を使う')).toBe(true);
    expect(answers('DB のバージョンは？', 'DB は最新版を使う')).toBe(true);
    expect(answers('DB のバージョンは？', 'DB の導入手順')).toBe(false);
  });
});
