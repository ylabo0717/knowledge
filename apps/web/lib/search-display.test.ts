import type { SearchMatch } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { searchPath } from './note-display';
import {
  coverageText,
  fullTextOnlyNotice,
  highlightParts,
  hybridUnsupportedText,
  markedHighlights,
  matchChoices,
  paraphraseOptions,
  paraphraseSearchPath,
  RELATED_CANDIDATES_LIMIT,
  relatedCandidates,
  relatedSearchInput,
  relatedStatus,
  searchOptions,
  searchRetries,
  searchStatus,
} from './search-display';

const t = { condition: wordsIn('SearchConditions'), text: wordsIn('SearchDisplay') };

/** 提案の文とリンク先 */
const retryLinks = (...args: Parameters<typeof searchRetries>) =>
  searchRetries(...args).map(({ label, path }) => ({ label, path }));

describe('検索の結果の見せ方', () => {
  it('API が返した正規表現（highlights）に一致したところを、英字の大文字と小文字を区別せずに印を付けて分ける', () => {
    expect(highlightParts('測定CSVの取込で、csv を確認する', ['Csv'])).toEqual([
      { text: '測定', mark: false },
      { text: 'CSV', mark: true },
      { text: 'の取込で、', mark: false },
      { text: 'csv', mark: true },
      { text: ' を確認する', mark: false },
    ]);
  });

  it('複数の語はどれにも印を付け、同じところから始まる語は長い方に付ける', () => {
    expect(highlightParts('CSVの先頭ゼロ', ['先頭', 'CSV', '先頭ゼロ'])).toEqual([
      { text: 'CSV', mark: true },
      { text: 'の', mark: false },
      { text: '先頭ゼロ', mark: true },
    ]);
  });

  it('重なって一致した語は、始まる位置が違ってもどちらにも印が付くよう 1 つの印にまとめる', () => {
    expect(highlightParts('東京都庁', ['東京', '京都'])).toEqual([
      { text: '東京都', mark: true },
      { text: '庁', mark: false },
    ]);
    expect(highlightParts('xabcx', ['bc', 'ab'])).toEqual([
      { text: 'x', mark: false },
      { text: 'abc', mark: true },
      { text: 'x', mark: false },
    ]);
    // 同じ語が重なって並んでも、続きの一致を落とさない
    expect(highlightParts('aaab', ['aa'])).toEqual([
      { text: 'aaa', mark: true },
      { text: 'b', mark: false },
    ]);
  });

  it('濁点を分けて書いた（NFD の）題にも、ふつうに書いた語で印を付ける', () => {
    expect(highlightParts('新しいガイド'.normalize('NFD'), ['ガイド'])).toEqual([
      { text: '新しい', mark: false },
      { text: 'ガイド', mark: true },
    ]);
  });

  it('サロゲートペアの文字（絵文字・「𠮷」）で始まる語も、どの一致にも印を付けて終わる', () => {
    expect(highlightParts('a😀b😀', ['😀'])).toEqual([
      { text: 'a', mark: false },
      { text: '😀', mark: true },
      { text: 'b', mark: false },
      { text: '😀', mark: true },
    ]);
    expect(highlightParts('𠮷野家の𠮷𠮷', ['𠮷', '𠮷𠮷'])).toEqual([
      { text: '𠮷', mark: true },
      { text: '野家の', mark: false },
      { text: '𠮷𠮷', mark: true },
    ]);
  });

  it('正規表現として探す（記号を逃がし、空白を \\s+ にするのは API）', () => {
    expect(highlightParts('C++ で 50% のとき', [String.raw`c\+\+`, '50%'])).toEqual([
      { text: 'C++', mark: true },
      { text: ' で ', mark: false },
      { text: '50%', mark: true },
      { text: ' のとき', mark: false },
    ]);
    expect(highlightParts('CSV 先頭ゼロ', [String.raw`CSV\s+先頭ゼロ`])).toEqual([
      { text: 'CSV 先頭ゼロ', mark: true },
    ]);
  });

  it('おすすめの識別子全体の照合（前後の読みと先読み）のとおりに、v1.20 の頭には印を付けない', () => {
    const v12 = String.raw`(?<![A-Za-z0-9_])(?<![A-Za-z0-9_][.#-])v1\.2(?![A-Za-z0-9_])(?![.#-][A-Za-z0-9_])`;
    expect(highlightParts('v1.20 と v1.2。', [v12])).toEqual([
      { text: 'v1.20 と ', mark: false },
      { text: 'v1.2', mark: true },
      { text: '。', mark: false },
    ]);
  });

  it('一致しなければ、印のない 1 つにする', () => {
    expect(highlightParts('本文', ['設計'])).toEqual([{ text: '本文', mark: false }]);
    expect(highlightParts('本文', [])).toEqual([{ text: '本文', mark: false }]);
  });

  it('語がそろったところを、強調の色に頼らず文字で書く。抜粋が本文の読む画面に出る一致でなければ、そう添える', () => {
    const body = { matchedIn: 'body' } as const;
    expect(coverageText({ ...body, coverage: 'title' }, 2, t)).toBe('タイトル');
    expect(coverageText({ matchedIn: 'title', coverage: 'title' }, 2, t)).toBe(
      'タイトル（本文には一致していません）',
    );
    expect(coverageText({ matchedIn: 'source', coverage: 'title' }, 2, t)).toBe(
      'タイトル（本文ではリンク先の URL など、画面に表示されない部分に一致）',
    );
    expect(coverageText({ ...body, coverage: 'section' }, 2, t)).toBe('同じ節');
    // 語が 1 つなら、節にそろうとは言わない
    expect(coverageText({ ...body, coverage: 'section' }, 1, t)).toBe('本文');
    expect(coverageText({ ...body, coverage: 'titleAndSection' }, 2, t)).toBe('タイトルと本文');
    expect(coverageText({ matchedIn: 'sections', coverage: 'sections' }, 2, t)).toBe(
      '複数の節（語が 1 つの節にそろっていません）',
    );
    expect(coverageText({ matchedIn: 'source', coverage: 'source' }, 1, t)).toBe(
      '原文のみ（本文ではリンク先の URL など、画面に表示されない部分に一致）',
    );
    expect(coverageText({ matchedIn: 'attachment', coverage: 'attachment' }, 1, t)).toBe(
      '添付ファイル（タイトルと本文にない語が、添付ファイルの名前か中の文字に一致）',
    );
  });

  it('並び順・探すところ・期間の選択肢は、ほかの条件はそのままで続きの位置を捨てたパスと、いま選んでいるかを持つ', () => {
    const options = searchOptions(
      {
        q: 'CSV 先頭ゼロ',
        match: 'all',
        tag: 'db',
        sort: 'updated',
        target: 'any',
        period: '7d',
        cursor: 'c',
      },
      t.condition,
    );
    const q = 'q=CSV+%E5%85%88%E9%A0%AD%E3%82%BC%E3%83%AD&match=all&tag=db';
    expect(options.sort).toEqual([
      { label: '一致順', path: `/search?${q}&period=7d`, current: false },
      { label: '更新順', path: `/search?${q}&sort=updated&period=7d`, current: true },
    ]);
    expect(options.target).toEqual([
      { label: 'タイトルと本文', path: `/search?${q}&sort=updated&period=7d`, current: true },
      {
        label: 'タイトルのみ',
        path: `/search?${q}&sort=updated&target=title&period=7d`,
        current: false,
      },
      {
        label: '添付ファイルも含む',
        path: `/search?${q}&sort=updated&target=withAttachments&period=7d`,
        current: false,
      },
    ]);
    expect(options.period).toEqual([
      { label: 'すべて', path: `/search?${q}&sort=updated`, current: false },
      { label: '過去 7 日', path: `/search?${q}&sort=updated&period=7d`, current: true },
      { label: '過去 30 日', path: `/search?${q}&sort=updated&period=30d`, current: false },
    ]);
  });

  it('探す範囲の選択肢は、すべてのノートとブックマーク内を、ほかの条件はそのままで行き来できるパスで持つ（範囲を省いた URL はすべてのノート）', () => {
    const query = {
      q: '障害',
      match: 'all',
      author: 'bob',
      sort: 'updated',
      target: 'title',
      period: '30d',
      cursor: 'c',
    } as const;
    const same = 'q=%E9%9A%9C%E5%AE%B3&match=all&author=bob&sort=updated&target=title&period=30d';
    const all = { label: 'すべてのノート', path: `/search?${same}` };
    const bookmarks = { label: 'ブックマーク内', path: `/search?${same}&scope=bookmarks` };
    expect(searchOptions(query, t.condition).scope).toEqual([
      { ...all, current: true },
      { ...bookmarks, current: false },
    ]);
    expect(searchOptions({ ...query, scope: 'bookmarks' }, t.condition).scope).toEqual([
      { ...all, current: false },
      { ...bookmarks, current: true },
    ]);
  });

  it('一致がないときの提案は、いまの条件から 1 つだけ変えた検索を、変える前と後を書いて並べ、続きの位置は捨てる', () => {
    const query = {
      q: 'ＣＳＶ 先頭ゼロ',
      match: 'literal',
      author: 'alice',
      tag: '取込',
      sort: 'updated',
      target: 'title',
      period: '7d',
      scope: 'bookmarks',
      cursor: 'c',
    } as const;
    // 変えない条件はそのまま URL に残す（並び順は結果の有無を変えないので、提案では変えない）
    const url = (params: Record<string, string>) => `/search?${new URLSearchParams(params)}`;
    const kept = { sort: 'updated', target: 'title', period: '7d', scope: 'bookmarks' };
    expect(retryLinks(query, t, false)).toEqual([
      {
        label: '検索対象を「ブックマーク内」から「すべてのノート」に変更',
        path: url({
          q: 'ＣＳＶ 先頭ゼロ',
          author: 'alice',
          tag: '取込',
          sort: 'updated',
          target: 'title',
          period: '7d',
        }),
      },
      {
        label:
          '言葉を「ＣＳＶ 先頭ゼロ」から「CSV 先頭ゼロ」に変更（英数字は半角、カタカナは全角に統一）',
        path: url({ q: 'CSV 先頭ゼロ', author: 'alice', tag: '取込', ...kept }),
      },
      {
        label: '検索方法を「連続一致」から「すべての語」に変更',
        path: url({ q: 'ＣＳＶ 先頭ゼロ', match: 'all', author: 'alice', tag: '取込', ...kept }),
      },
      {
        label: '期間を「過去 7 日」から「すべて」に変更',
        path: url({
          q: 'ＣＳＶ 先頭ゼロ',
          author: 'alice',
          tag: '取込',
          sort: 'updated',
          target: 'title',
          scope: 'bookmarks',
        }),
      },
      {
        label: '検索範囲を「タイトルのみ」から「タイトルと本文」に変更',
        path: url({
          q: 'ＣＳＶ 先頭ゼロ',
          author: 'alice',
          tag: '取込',
          sort: 'updated',
          period: '7d',
          scope: 'bookmarks',
        }),
      },
      {
        label: '書いた人「@alice」の絞り込みを外す',
        path: url({ q: 'ＣＳＶ 先頭ゼロ', tag: '取込', ...kept }),
      },
      {
        label: 'タグ「取込」の絞り込みを外す',
        path: url({ q: 'ＣＳＶ 先頭ゼロ', author: 'alice', ...kept }),
      },
    ]);
  });

  /** 言葉だけを変える提案の、変えたあとの言葉。検索範囲はいちばん広い（添付ファイルも含む）ので、広げる提案は出ない */
  const changedWords = (q: string, match: SearchMatch = 'all') =>
    retryLinks({ q, match, sort: 'relevance', target: 'withAttachments' }, t, false).map(
      ({ label, path }) => [new URL(path, 'http://localhost').searchParams.get('q'), label],
    );

  it.each([
    ['ＥＲＲ＿４２', 'ERR_42'],
    ['ｖ１．２', 'v1.2'],
    ['ｾﾝｻｰ', 'センサー'],
    ['ﾊﾞｯｸｱｯﾌﾟ', 'バックアップ'],
    ['｢ﾃﾞｰﾀ･ｾﾝﾀｰ｣', '「データ・センター」'],
    // 英字の大文字と小文字と、英数字とつながらない記号は変えない
    ['Ｅｒｒ＿４２ ｶﾅ （ＣＳＶ）！', 'Err_42 カナ （CSV）！'],
  ])('文字の幅をそろえる提案は、「%s」を「%s」に変える', (q, width) => {
    expect(changedWords(q)).toEqual([
      [width, `言葉を「${q}」から「${width}」に変更（英数字は半角、カタカナは全角に統一）`],
    ]);
  });

  it('文字の幅がそろっていれば、幅の提案は出さない', () => {
    expect(changedWords('CSV 先頭ゼロ（＿） センサー')).toEqual([]);
    // 半角のかぎかっこや句読点は、半角のカナとつながるものだけを一緒に変える
    expect(changedWords('｢障害｣､復旧')).toEqual([]);
  });

  it('助詞で区切る提案は、漢字・カタカナ・英数字に挟まれた助詞を除いて、語に分ける', () => {
    expect(changedWords('復旧の手順')).toEqual([
      ['復旧 手順', '言葉を「復旧の手順」から「復旧 手順」に変更（助詞を除き、語ごとに検索）'],
    ]);
    const words = (q: string, match?: SearchMatch) => changedWords(q, match).map(([to]) => to);
    expect(words('ERR_42の復旧', 'hybrid')).toEqual(['ERR_42 復旧']);
    expect(words('サーバーの障害を連絡')).toEqual(['サーバー 障害 連絡']);
    // 濁点を分けて書いた文字（NFD）も、見た目どおりに見分ける
    expect(words('サーバの障害'.normalize('NFD'))).toEqual(['サーバ 障害']);
    // 半角のカナは、幅をそろえる提案と並べて出す
    expect(words('ｻｰﾊﾞｰの障害')).toEqual(['サーバーの障害', 'ｻｰﾊﾞｰ 障害']);
    expect(words('ｻｲｽﾞの変更')).toEqual(['サイズの変更', 'ｻｲｽﾞ 変更']);
    // ひらがなに接するものは、助詞とは限らない
    expect(words('この手順')).toEqual([]);
    expect(words('手順のとき')).toEqual([]);
    // 連続一致では、区切っても続けて探す。語が多すぎれば API が断る
    expect(words('復旧の手順', 'literal')).toEqual([]);
    expect(words('a b c d e f g 復旧の手順')).toEqual([]);
  });

  it('番号の途中にも一致させる提案は、識別子の語があって、一致が広くなるときだけ出す。ほかの条件は変えない', () => {
    const base = { q: 'ERR_4 復旧', sort: 'updated', target: 'withAttachments' } as const;
    const partial = (match: SearchMatch, hasIdentifierTerms = true) =>
      retryLinks({ ...base, match }, t, hasIdentifierTerms);
    const path = `/search?${new URLSearchParams({ q: 'ERR_4 復旧', match: 'partial', sort: 'updated', target: 'withAttachments' })}`;
    expect(partial('all')).toEqual([
      {
        label:
          '検索方法を「すべての語」から「番号の部分一致」に変更（番号の一部だけが一致するノートも表示）',
        path,
      },
    ]);
    expect(partial('hybrid')).toMatchObject([{ path }]);
    expect(partial('partial')).toEqual([]);
    expect(partial('all', false)).toEqual([]);
    // 連続一致は番号の途中にも一致するので、語に分けるときも、番号全体で照合するすべての語ではなくこちらに変える
    expect(partial('literal')).toMatchObject([{ path }]);
    expect(retryLinks({ ...base, q: 'ERR_4', match: 'literal' }, t, true)).toEqual([]);
  });

  it('すべての語に変える提案は、連続一致で言葉に空白があり、すべての語で探せる数（上限まで）のときだけ出す', () => {
    const base = { sort: 'relevance', target: 'withAttachments' } as const;
    const labels = (q: string, match: 'all' | 'literal') =>
      retryLinks({ ...base, q, match }, t, false).map((retry) => retry.label);
    const toAll = '検索方法を「連続一致」から「すべての語」に変更';
    expect(labels('CSV　先頭ゼロ', 'literal')).toEqual([toAll]);
    expect(labels('a b c d e f g h', 'literal')).toEqual([toAll]);
    expect(labels('a b c d e f g が か\u3099', 'literal')).toEqual([toAll]);
    // 同じ語の繰り返しも、すべての語なら 1 語で探すので広くなる
    expect(labels('CSV csv', 'literal')).toEqual([toAll]);
    expect(labels('a　a', 'literal')).toEqual([toAll]);
    // 空白がなければ一致は変わらず、上限より多ければ探せない
    expect(labels('CSV', 'literal')).toEqual([]);
    expect(labels('a b c d e f g h i', 'literal')).toEqual([]);
    expect(labels('CSV 先頭ゼロ', 'all')).toEqual([]);
  });

  it('言葉なしで書いた人・タグで絞った一覧の提案は、残りの絞り込みがあるときだけ、書いた人かタグを 1 つ外す', () => {
    const base = { q: '', match: 'literal', sort: 'relevance', target: 'any' } as const;
    // # で始まるタグは、URL で同じタグを指す形（tagParam）にして残す
    expect(retryLinks({ ...base, author: 'alice', tag: '#csv' }, t, false)).toEqual([
      {
        label: '書いた人「@alice」の絞り込みを外す',
        path: `/search?${new URLSearchParams({ q: '', tag: '##csv' })}`,
      },
      {
        label: 'タグ「#csv」の絞り込みを外す',
        path: `/search?${new URLSearchParams({ q: '', author: 'alice' })}`,
      },
    ]);
    expect(retryLinks({ ...base, author: 'alice', scope: 'bookmarks' }, t, false)).toEqual([
      {
        label: '検索対象を「ブックマーク内」から「すべてのノート」に変更',
        path: '/search?q=&author=alice',
      },
    ]);
    // 1 つしか絞っていなければ、外すと探すものがなくなるので出さない
    expect(retryLinks({ ...base, author: 'alice' }, t, false)).toEqual([]);
    expect(retryLinks({ ...base, tag: '#csv' }, t, false)).toEqual([]);
    // 言葉で探すときだけの条件（一致のしかた・探すところ・期間）は、言葉がなければ提案しない
    expect(
      retryLinks(
        {
          ...base,
          target: 'title',
          period: '7d',
          scope: 'bookmarks',
          author: 'alice',
          tag: 'csv',
        },
        t,
        false,
      ).map((retry) => retry.label),
    ).toEqual([
      '検索対象を「ブックマーク内」から「すべてのノート」に変更',
      '書いた人「@alice」の絞り込みを外す',
      'タグ「csv」の絞り込みを外す',
    ]);
  });

  it('AI 生成を除いていて一致がなければ、除くのをやめる提案を出す。言葉なしの一覧でも、書いた人かタグが残れば出す', () => {
    const base = { match: 'all', sort: 'relevance', target: 'withAttachments' } as const;
    const label = '「AI 生成を除く」の絞り込みを外す';
    expect(retryLinks({ ...base, q: '設計', aiGenerated: 'hide' }, t, false)).toEqual([
      { label, path: searchPath({ ...base, q: '設計' }) },
    ]);
    expect(retryLinks({ ...base, q: '', author: 'alice', aiGenerated: 'hide' }, t, false)).toEqual([
      { label, path: searchPath({ ...base, q: '', author: 'alice' }) },
    ]);
  });

  it('探すところの提案は 1 段だけ広げる（タイトルのみはタイトルと本文へ、タイトルと本文は添付ファイルも含むへ）。添付ファイルも含むなら出さない', () => {
    const base = { q: '設計', match: 'all', sort: 'relevance' } as const;
    const targetRetries = (target: 'any' | 'title' | 'withAttachments') =>
      retryLinks({ ...base, target }, t, false).filter((retry) =>
        retry.label.startsWith('検索範囲'),
      );
    expect(targetRetries('title')).toEqual([
      {
        label: '検索範囲を「タイトルのみ」から「タイトルと本文」に変更',
        path: `/search?${new URLSearchParams({ q: '設計', match: 'all' })}`,
      },
    ]);
    expect(targetRetries('any')).toEqual([
      {
        label: '検索範囲を「タイトルと本文」から「添付ファイルも含む」に変更',
        path: `/search?${new URLSearchParams({ q: '設計', match: 'all', target: 'withAttachments' })}`,
      },
    ]);
    expect(targetRetries('withAttachments')).toEqual([]);
  });

  it('言葉で探すときの提案も、残すタグは URL で同じタグを指す形にする', () => {
    expect(
      retryLinks(
        {
          q: '設計',
          match: 'all',
          sort: 'relevance',
          target: 'withAttachments',
          author: 'alice',
          tag: '#csv',
        },
        t,
        false,
      ),
    ).toEqual([
      {
        label: '書いた人「@alice」の絞り込みを外す',
        path: `/search?${new URLSearchParams({ q: '設計', match: 'all', tag: '##csv', target: 'withAttachments' })}`,
      },
      {
        label: 'タグ「#csv」の絞り込みを外す',
        path: `/search?${new URLSearchParams({ q: '設計', match: 'all', author: 'alice', target: 'withAttachments' })}`,
      },
    ]);
  });

  it('言葉なしで絞った一覧の読み上げは、絞っている書いた人・タグと、先頭のページの結果を書く', () => {
    const query = { q: '', match: 'all', sort: 'relevance', target: 'any' } as const;
    expect(searchStatus({ ...query, author: 'alice', tag: '取込' }, 'items', t)).toBe(
      '書いた人 @alice・タグ「取込」で絞り込みました。条件に合うノートを表示しています。',
    );
    expect(searchStatus({ ...query, tag: '取込' }, 'none', t)).toBe(
      'タグ「取込」で絞り込みました。条件に合うノートはありません。',
    );
    expect(searchStatus({ ...query, author: 'alice' }, 'failed', t)).toBe(
      '書いた人 @aliceで絞り込みました。',
    );
    expect(searchStatus({ ...query, tag: '取込', scope: 'bookmarks' }, 'none', t)).toBe(
      'ブックマーク内・タグ「取込」で絞り込みました。条件に合うノートはありません。',
    );
    expect(searchStatus({ ...query, author: 'alice', aiGenerated: 'hide' }, 'items', t)).toBe(
      '書いた人 @alice・AI 生成以外で絞り込みました。条件に合うノートを表示しています。',
    );
  });

  it('結果の更新を読み上げる文は、結果を左右する条件と、先頭のページの結果を書く', () => {
    const query = { q: 'CSV 先頭ゼロ', match: 'all', sort: 'updated', target: 'any' } as const;
    expect(searchStatus(query, 'items', t)).toBe(
      '「CSV 先頭ゼロ」をすべての語で検索しました。一致したノートを表示しています。',
    );
    expect(searchStatus({ ...query, match: 'literal' }, 'none', t)).toBe(
      '「CSV 先頭ゼロ」を連続一致で検索しました。一致するノートはありません。',
    );
    expect(
      searchStatus(
        { ...query, target: 'title', period: '30d', author: 'alice', tag: '取込', cursor: '' },
        'none',
        t,
      ),
    ).toBe(
      '「CSV 先頭ゼロ」をすべての語で、タイトルのみ・過去 30 日・書いた人 @alice・タグ「取込」に絞り込んで検索しました。一致するノートはありません。',
    );
    // 添付ファイルも含めるのは広げる条件なので、絞った条件とは分けて書く
    expect(searchStatus({ ...query, target: 'withAttachments' }, 'items', t)).toBe(
      '「CSV 先頭ゼロ」をすべての語で、添付ファイルも含めて検索しました。一致したノートを表示しています。',
    );
    expect(searchStatus({ ...query, target: 'withAttachments', period: '7d' }, 'none', t)).toBe(
      '「CSV 先頭ゼロ」をすべての語で、添付ファイルも含めて、過去 7 日に絞り込んで検索しました。一致するノートはありません。',
    );
    expect(searchStatus({ ...query, scope: 'bookmarks' }, 'items', t)).toBe(
      '「CSV 先頭ゼロ」をすべての語で、ブックマーク内に絞り込んで検索しました。一致したノートを表示しています。',
    );
    expect(searchStatus({ ...query, aiGenerated: 'hide' }, 'items', t)).toBe(
      '「CSV 先頭ゼロ」をすべての語で、AI 生成以外に絞り込んで検索しました。一致したノートを表示しています。',
    );
    // すべてのノート（既定）は絞り込みとして書かない
    expect(searchStatus({ ...query, scope: 'all' }, 'items', t)).toBe(
      '「CSV 先頭ゼロ」をすべての語で検索しました。一致したノートを表示しています。',
    );
    // 0 件で続きのあるページと読み込めなかったときは、それぞれの案内が読み上げられるので、結果は書かない
    expect(searchStatus(query, 'emptyPage', t)).toBe(
      '「CSV 先頭ゼロ」をすべての語で検索しました。',
    );
    expect(searchStatus(query, 'failed', t)).toBe('「CSV 先頭ゼロ」をすべての語で検索しました。');
  });

  describe('言い換えの関連候補', () => {
    const query = {
      q: 'CSV 先頭の0が消える',
      match: 'all',
      tag: 'db',
      sort: 'relevance',
      target: 'any',
      cursor: 'c',
    } as const;
    const zero = { from: '先頭の0が消える', to: '先頭ゼロが落ちる', q: 'CSV 先頭ゼロが落ちる' };
    const fall = { from: '先頭の0が消える', to: '先頭の0が落ちる', q: 'CSV 先頭の0が落ちる' };
    const q =
      'q=CSV+%E5%85%88%E9%A0%AD%E3%81%AE0%E3%81%8C%E6%B6%88%E3%81%88%E3%82%8B&match=all&tag=db';

    it('提案ごとに、何をどう言い換えるかと、ほかの条件はそのままで続きの位置を捨て、選んだ言い換えを付けて関連候補の枠へ移るパスを持つ', () => {
      expect(paraphraseOptions(query, [zero, fall], t)).toEqual([
        {
          label: '「先頭の0が消える」を「先頭ゼロが落ちる」に言い換えて検索',
          path: `/search?${q}&related=CSV+%E5%85%88%E9%A0%AD%E3%82%BC%E3%83%AD%E3%81%8C%E8%90%BD%E3%81%A1%E3%82%8B#related-candidates`,
          current: false,
        },
        {
          label: '「先頭の0が消える」を「先頭の0が落ちる」に言い換えて検索',
          path: `/search?${q}&related=CSV+%E5%85%88%E9%A0%AD%E3%81%AE0%E3%81%8C%E8%90%BD%E3%81%A1%E3%82%8B#related-candidates`,
          current: false,
        },
      ]);
      expect(
        paraphraseOptions({ ...query, related: zero.q }, [zero, fall], t).map((o) => o.current),
      ).toEqual([true, false]);
    });

    it('言い換えた言葉の検索の結果をすべて見るパスは、言葉だけを替えてほかの条件を残し、関連候補の選択と続きの位置は捨てる', () => {
      expect(paraphraseSearchPath({ ...query, related: zero.q }, zero)).toBe(
        '/search?q=CSV+%E5%85%88%E9%A0%AD%E3%82%BC%E3%83%AD%E3%81%8C%E8%90%BD%E3%81%A1%E3%82%8B&match=all&tag=db',
      );
    });

    it('ブックマーク内・添付ファイルも含めて探していても、提案と結果をすべて見るパスはその範囲と探すところを残す', () => {
      const scoped = { ...query, target: 'withAttachments', scope: 'bookmarks' } as const;
      const [option] = paraphraseOptions(scoped, [zero], t);
      const params = new URL(option?.path ?? '', 'http://x').searchParams;
      expect([params.get('target'), params.get('scope'), params.get('related')]).toEqual([
        'withAttachments',
        'bookmarks',
        zero.q,
      ]);
      const all = new URL(paraphraseSearchPath(scoped, zero), 'http://x').searchParams;
      expect([all.get('q'), all.get('target'), all.get('scope')]).toEqual([
        zero.q,
        'withAttachments',
        'bookmarks',
      ]);
    });

    it('関連候補は、言葉だけを言い換えた言葉に替え、ほかの条件（探す範囲・探すところ・期間・絞り込み）はそのままで上位を探す', () => {
      expect(
        relatedSearchInput(
          {
            ...query,
            author: '',
            target: 'withAttachments',
            period: '30d',
            scope: 'bookmarks',
            aiGenerated: 'hide',
            related: zero.q,
          },
          zero,
        ),
      ).toEqual({
        q: zero.q,
        match: 'all',
        author: undefined,
        tag: 'db',
        sort: 'relevance',
        target: 'withAttachments',
        period: '30d',
        scope: 'bookmarks',
        aiGenerated: 'hide',
        limit: RELATED_CANDIDATES_LIMIT,
      });
    });

    it('関連候補は、元の検索の結果のページに出したノートを除き、言い換えても一致がない・どれも上にある・読み込めなかったを分ける', () => {
      const a = { id: 'a' };
      const b = { id: 'b' };
      expect(relatedCandidates([a, b], new Set(['b']))).toEqual({ kind: 'items', items: [a] });
      expect(relatedCandidates([a, b], new Set())).toEqual({ kind: 'items', items: [a, b] });
      expect(relatedCandidates([], new Set(['a']))).toEqual({ kind: 'none' });
      expect(relatedCandidates([a, b], new Set(['a', 'b']))).toEqual({ kind: 'allShown' });
      expect(relatedCandidates(null, new Set())).toEqual({ kind: 'failed' });
    });

    it('関連候補を読み上げる文は、言い換えた言葉と、0 件の検索の結果と区別できる結果を書く', () => {
      expect(relatedStatus(zero.q, 'items', t)).toBe(
        '「CSV 先頭ゼロが落ちる」に言い換えて一致したノートを、関連候補として表示しています。',
      );
      expect(relatedStatus(zero.q, 'none', t)).toBe(
        '「CSV 先頭ゼロが落ちる」に言い換えても、一致するノートはありません。',
      );
      expect(relatedStatus(zero.q, 'allShown', t)).toBe(
        '「CSV 先頭ゼロが落ちる」に言い換えて一致した上位のノートは、どれも上の検索結果にあります。',
      );
    });
  });

  describe('おすすめ（match=hybrid）', () => {
    const url = (params: Record<string, string>) => `/search?${new URLSearchParams(params)}`;
    const query = {
      q: 'CSV 先頭ゼロ',
      match: 'hybrid',
      tag: 'db',
      sort: 'relevance',
      target: 'any',
      period: '7d',
      cursor: 'c',
    } as const;

    it('検索欄の一致のしかたは、おすすめ・すべての語・連続一致の順に並べる', () => {
      for (const current of ['hybrid', 'all', 'literal'] as const) {
        expect(matchChoices(current).map((match) => t.condition(`match.${match}`))).toEqual([
          'おすすめ',
          'すべての語',
          '連続一致',
        ]);
      }
    });

    it('番号の部分一致で探しているときだけ、その選択肢も並べる（検索し直しても、選んだ一致のしかたが変わらない）', () => {
      expect(matchChoices('partial')).toEqual(['hybrid', 'all', 'literal', 'partial']);
    });

    it('おすすめで使えない並び順と探すところを選ぶと、選んだ条件のまま、すべての語の全文検索で探すパスにする', () => {
      const options = searchOptions(query, t.condition);
      const kept = { tag: 'db', period: '7d' };
      expect(options.sort).toEqual([
        {
          label: '一致順',
          path: url({ q: 'CSV 先頭ゼロ', match: 'hybrid', ...kept }),
          current: true,
        },
        {
          label: '更新順',
          path: url({ q: 'CSV 先頭ゼロ', match: 'all', tag: 'db', sort: 'updated', period: '7d' }),
          current: false,
        },
      ]);
      expect(options.target.map((option) => option.path)).toEqual([
        url({ q: 'CSV 先頭ゼロ', match: 'hybrid', ...kept }),
        url({ q: 'CSV 先頭ゼロ', match: 'all', tag: 'db', target: 'title', period: '7d' }),
        url({
          q: 'CSV 先頭ゼロ',
          match: 'hybrid',
          tag: 'db',
          target: 'withAttachments',
          period: '7d',
        }),
      ]);
      // 期間と探す範囲はおすすめでも使えるので、おすすめのまま
      expect(options.period.map((option) => option.path)).toEqual([
        url({ q: 'CSV 先頭ゼロ', match: 'hybrid', tag: 'db' }),
        url({ q: 'CSV 先頭ゼロ', match: 'hybrid', ...kept }),
        url({ q: 'CSV 先頭ゼロ', match: 'hybrid', tag: 'db', period: '30d' }),
      ]);
      expect(options.scope[1]?.path).toBe(
        url({ q: 'CSV 先頭ゼロ', match: 'hybrid', ...kept, scope: 'bookmarks' }),
      );
      // すべての語から一致順に戻しても、黙っておすすめには戻さない
      expect(
        searchOptions({ ...query, match: 'all', sort: 'updated' }, t.condition).sort[0]?.path,
      ).toBe(url({ q: 'CSV 先頭ゼロ', match: 'all', ...kept }));
    });

    it('すべての語か連続一致で、おすすめで使えない並び順か探すところを選んでいれば、全文検索で探していることと、おすすめに戻すパスを出す', () => {
      expect(fullTextOnlyNotice({ ...query, match: 'all', sort: 'updated' }, t)).toEqual({
        text: '「更新順」を選んでいるため、おすすめ（言葉の一致と意味の近さで検索）ではなく、すべての語の全文検索で結果を表示しています。',
        hybridLabel: '「タイトルと本文」「一致順」に戻して、おすすめで検索',
        hybridPath: url({ q: 'CSV 先頭ゼロ', match: 'hybrid', tag: 'db', period: '7d' }),
      });
      expect(
        fullTextOnlyNotice({ ...query, match: 'literal', sort: 'updated', target: 'title' }, t)
          ?.text,
      ).toBe(
        '「タイトルのみ」「更新順」を選んでいるため、おすすめ（言葉の一致と意味の近さで検索）ではなく、連続一致の全文検索で結果を表示しています。',
      );
      expect(fullTextOnlyNotice({ ...query, match: 'all' }, t)).toBeNull();
      expect(
        fullTextOnlyNotice({ ...query, match: 'all', target: 'withAttachments' }, t),
      ).toBeNull();
      expect(fullTextOnlyNotice(query, t)).toBeNull();
      // 濁点の入力の違いを除くと8語なので、タイトルだけを探した後もおすすめへ戻れる。
      expect(
        fullTextOnlyNotice(
          { ...query, q: 'a b c d e f g が か\u3099', match: 'all', target: 'title' },
          t,
        )?.hybridLabel,
      ).toContain('おすすめで検索');
      // おすすめで探せる語の数（すべての語と同じ上限）を超える言葉は、おすすめに戻しても探せないので案内しない
      expect(
        fullTextOnlyNotice(
          { ...query, q: 'a b c d e f g h i', match: 'literal', target: 'title' },
          t,
        ),
      ).toBeNull();
      expect(
        fullTextOnlyNotice(
          { ...query, q: 'a b c d e f g h', match: 'literal', target: 'title' },
          t,
        ),
      ).not.toBeNull();
    });

    it('おすすめで使えない並び順か探すところの URL は、おすすめで使えない条件と、選んだ条件のまますべての語で探すことを書く', () => {
      expect(hybridUnsupportedText({ ...query, target: 'title' }, t)).toEqual({
        text: 'おすすめ（言葉の一致と意味の近さで検索）は、「タイトルのみ」か「更新順」を選んでいるときは使えません。',
        fullTextLabel: '「タイトルのみ」のまま、すべての語で検索',
        hybridLabel: '「添付ファイルも含む」「一致順」に戻して、おすすめで検索',
      });
    });

    it('一致がないときに探すところを広げる提案は、おすすめのまま添付ファイルも含める', () => {
      const targetRetries = retryLinks(query, t, false).filter((retry) =>
        retry.label.startsWith('検索範囲'),
      );
      expect(targetRetries).toEqual([
        {
          label: '検索範囲を「タイトルと本文」から「添付ファイルも含む」に変更',
          path: url({
            q: 'CSV 先頭ゼロ',
            match: 'hybrid',
            tag: 'db',
            target: 'withAttachments',
            period: '7d',
          }),
        },
      ]);
      expect(
        retryLinks(query, t, false).find((retry) => retry.label.startsWith('期間'))?.path,
      ).toBe(url({ q: 'CSV 先頭ゼロ', match: 'hybrid', tag: 'db' }));
    });

    it('意味だけで見つけた結果は、語が一致していないので、題と抜粋のどこにも印を付けない', () => {
      const highlights = ['CSV', '先頭ゼロ'];
      expect(markedHighlights({ matchedIn: 'semantic' }, highlights)).toEqual([]);
      expect(markedHighlights({ matchedIn: 'body' }, highlights)).toBe(highlights);
      expect(markedHighlights({ matchedIn: 'title' }, highlights)).toBe(highlights);
    });

    it('意味だけで見つけた結果の語がそろったところは「意味が近い」と書く', () => {
      expect(coverageText({ matchedIn: 'semantic', coverage: 'semantic' }, 2, t)).toBe(
        '意味が近い',
      );
    });

    it('結果の更新を読み上げる文は、おすすめで探したと書く', () => {
      expect(searchStatus(query, 'items', t)).toBe(
        '「CSV 先頭ゼロ」をおすすめで、過去 7 日・タグ「db」に絞り込んで検索しました。一致したノートを表示しています。',
      );
    });
  });
});

it.each(['all', 'hybrid'] as const)(
  'ブックマーク内の「162,000」が0件なら桁区切りなしで再検索できる（%s）',
  (match) => {
    const retries = retryLinks(
      { q: '162,000', match, scope: 'bookmarks', sort: 'relevance', target: 'withAttachments' },
      t,
      false,
    );
    expect(retries).toContainEqual({
      label: '桁区切りを外して「162000」で検索',
      path: `/search?q=162000&match=${match}&target=withAttachments&scope=bookmarks`,
    });
  },
);
