import { describe, expect, it } from 'vitest';
import { draftDiff } from './draft-diff';

const draft = (
  title: string,
  markdown: string,
  tags: string[] = [],
  emoji: string | null = null,
  aiGenerated = false,
) => ({ title, tags, emoji, aiGenerated, markdown });

describe('draftDiff（食い違いで見せる、手元と最新の差）', () => {
  it('同じ内容なら、どれも差はない', () => {
    expect(draftDiff(draft('題', '一\n二', ['a']), draft('題', '一\n二', ['a']))).toEqual({
      title: null,
      tags: null,
      emoji: null,
      aiGenerated: null,
      body: null,
    });
  });

  it('題とタグが違えば、手元と最新の両方を出す', () => {
    const diff = draftDiff(
      draft('手元の題', '', ['設計', '運用']),
      draft('最新の題', '', ['設計']),
    );
    expect(diff.title).toEqual({ local: '手元の題', latest: '最新の題' });
    expect(diff.tags).toEqual({ local: ['設計', '運用'], latest: ['設計'] });
  });

  it('タグは全角と半角をそろえて比べる。大文字と小文字だけの違いは、表記の差として見せる', () => {
    expect(draftDiff(draft('', '', ['LLM']), draft('', '', ['llm'])).tags).toEqual({
      local: ['LLM'],
      latest: ['llm'],
    });
    expect(draftDiff(draft('', '', ['ＡＰＩ']), draft('', '', ['API'])).tags).toBeNull();
  });

  it('絵文字が違えば、手元と最新の両方を出す（外したときは null）', () => {
    expect(draftDiff(draft('', '', [], '📘'), draft('', '', [], '🧪')).emoji).toEqual({
      local: '📘',
      latest: '🧪',
    });
    expect(draftDiff(draft('', '', [], null), draft('', '', [], '🧪')).emoji).toEqual({
      local: null,
      latest: '🧪',
    });
    expect(draftDiff(draft('', '', [], '📘'), draft('', '', [], '📘')).emoji).toBeNull();
  });

  it('AI 生成の印が違えば、手元と最新の両方を出す', () => {
    const [marked, unmarked] = [true, false].map((ai) => draft('', '', [], null, ai));
    if (marked === undefined || unmarked === undefined) throw new Error('下書きがない');
    expect(draftDiff(marked, unmarked).aiGenerated).toEqual({ local: true, latest: false });
    expect(draftDiff(unmarked, marked).aiGenerated).toEqual({ local: false, latest: true });
    expect(draftDiff(marked, marked).aiGenerated).toBeNull();
  });

  it('本文は前後の同じ行を除き、最初に違う行から最後に違う行までを、その行番号とともに出す', () => {
    const local = '見出し\n現象\n調査結果\n手元の追記\nまとめ';
    const latest = '見出し\n現象\nAI の追記\nまとめ';
    expect(draftDiff(draft('', local), draft('', latest)).body).toEqual({
      line: 3,
      local: ['調査結果', '手元の追記'],
      latest: ['AI の追記'],
    });
  });

  it('改行の書き方（CRLF と LF）だけの違いは、差に数えない', () => {
    const latest = draft('', '見出し\r\n現象\r\nまとめ');
    expect(draftDiff(draft('', '見出し\n現象\nまとめ'), latest).body).toBeNull();
    expect(draftDiff(draft('', '見出し\n追記\nまとめ'), latest).body).toEqual({
      line: 2,
      local: ['追記'],
      latest: ['現象'],
    });
  });

  it('末尾に足しただけなら、足した行だけを出す（最新の側は空）', () => {
    expect(draftDiff(draft('', '現象\n調査結果'), draft('', '現象')).body).toEqual({
      line: 2,
      local: ['調査結果'],
      latest: [],
    });
  });
});
