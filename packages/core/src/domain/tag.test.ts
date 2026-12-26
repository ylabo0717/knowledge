import { describe, expect, it } from 'vitest';
import { mergeTagNames, type TagNameCount, tagKey, tagName, tagOf, uniqueTagNames } from './tag.js';

describe('tagName', () => {
  it('付けた人の大文字と小文字、途中の空白と # を残す', () => {
    for (const name of ['GitHub Copilot', 'LLM', 'C++', 'C#', '設計', 'pg_bigm']) {
      expect(tagName(name)).toBe(name);
    }
  });

  it('全角と半角をそろえる', () => {
    expect(tagName('ＡＰＩ２')).toBe('API2');
    expect(tagName('ﾃﾞｰﾀﾍﾞｰｽ')).toBe('データベース');
  });

  it('前後の空白を除き、続いた空白を 1 つにする。全角の空白・タブ・改行・制御文字も空白と同じに扱う', () => {
    for (const name of [
      '  GitHub  Copilot ',
      'GitHub　Copilot',
      'GitHub\tCopilot',
      'GitHub\r\nCopilot\n',
      'GitHub\u00a0Copilot',
      'GitHub\u0001\u0085Copilot\u007f',
    ]) {
      expect(tagName(name), JSON.stringify(name)).toBe('GitHub Copilot');
    }
  });

  it('そろえた表記をもう一度そろえても変わらない', () => {
    for (const name of ['a¨b', '㍿ テスト', 'İ', 'ΟΔΟΣ', 'ガイド'.normalize('NFD')]) {
      expect(tagName(tagName(name))).toBe(tagName(name));
    }
  });
});

describe('tagKey', () => {
  it('大文字と小文字、全角と半角、空白の数だけが違うタグは同じ鍵になる', () => {
    for (const name of ['github copilot', 'GITHUB COPILOT', 'ＧｉｔＨｕｂ　 Ｃｏｐｉｌｏｔ ']) {
      expect(tagKey(name)).toBe(tagKey('GitHub Copilot'));
    }
  });

  it('空白の有無や記号の違うタグは、別の鍵になる', () => {
    const names = ['GitHub Copilot', 'GitHubCopilot', 'GitHub-Copilot', 'C', 'C++', 'C#'];
    expect(new Set(names.map(tagKey)).size).toBe(names.length);
  });
});

describe('uniqueTagNames', () => {
  it('表記をそろえ、同じタグになるものは最初の 1 つの表記だけを付けた順に残す', () => {
    expect(
      uniqueTagNames(['設計', 'API', 'ａｐｉ', 'Docker', 'Api', '設計', 'git  hub', 'Git Hub']),
    ).toEqual(['設計', 'API', 'Docker', 'git hub']);
  });
});

describe('mergeTagNames', () => {
  const counts = (...rows: [string, number][]): TagNameCount[] =>
    rows.map(([name, count]) => ({ ...tagOf(name), count }));

  it('同じタグの数を足し、いちばん多く付いた表記にする', () => {
    expect(mergeTagNames(counts(['llm', 2], ['設計', 1], ['LLM', 3]))).toEqual([
      { key: tagKey('LLM'), name: 'LLM', count: 5 },
      { key: tagKey('設計'), name: '設計', count: 1 },
    ]);
  });

  it('同じ表記が分かれて渡されたら、足してから比べる（2 人分の数を並べて渡すとき）', () => {
    expect(mergeTagNames(counts(['hr', 3], ['HR', 2], ['HR', 2]))).toEqual([
      { key: tagKey('hr'), name: 'HR', count: 7 },
    ]);
  });

  it('同じ数の表記がいくつあっても、読む順によらず文字コードの順で先のものにする', () => {
    const rows = counts(['github copilot', 2], ['GitHub Copilot', 2], ['Github Copilot', 2]);
    const names = [rows, rows.toReversed()].map((given) => mergeTagNames(given)[0]?.name);
    expect(names).toEqual(['GitHub Copilot', 'GitHub Copilot']);
  });
});
