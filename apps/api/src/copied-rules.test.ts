import * as contract from '@knowledge/contract';
import * as core from '@knowledge/core';
import { describe, expect, it } from 'vitest';

// 契約と中核は互いに読み込まない（pnpm depcheck）ので、両方で使う決まりは写している。両方を読める API で突き合わせる
describe('契約と中核に写した決まり', () => {
  it('依頼を実行できる時間は同じ', () => {
    expect(contract.OPERATION_REQUEST_MINUTES * 60_000).toBe(core.OPERATION_REQUEST_TTL_MS);
  });

  it('1 つのトークンについて残しておく依頼の数は同じ', () => {
    expect(contract.OPERATION_REQUESTS_PER_TOKEN).toBe(core.OPERATION_REQUESTS_PER_TOKEN);
  });

  it('1 つのノートに残す自分用のチェックの数は同じ', () => {
    expect(contract.TASK_MARKS_MAX).toBe(core.TASK_MARKS_MAX);
  });

  it('1 つのノートに付けられる関係の数は同じ', () => {
    expect(contract.NOTE_RELATIONS_MAX).toBe(core.NOTE_RELATIONS_MAX);
  });

  it('下書きへの修正提案の件数と段落の長さの上限は同じ', () => {
    expect(contract.OPEN_SUGGESTIONS_MAX).toBe(core.OPEN_SUGGESTIONS_MAX);
    expect(contract.OPEN_READER_SUGGESTIONS_MAX).toBe(core.OPEN_READER_SUGGESTIONS_MAX);
    expect(contract.CLOSED_SUGGESTIONS_LISTED).toBe(core.CLOSED_SUGGESTIONS_LISTED);
    expect(contract.SUGGESTION_PARAGRAPH_MAX_LENGTH).toBe(core.SUGGESTION_PARAGRAPH_MAX_LENGTH);
  });

  it('AI の指摘を本文の修正にできるか（isSuggestedText・hasDirectionMarks）は、修正提案の登録と同じ決まり', () => {
    const { inputSchema } = contract.contract.suggestions.create['~orpc'];
    if (inputSchema === undefined) throw new Error('修正提案の登録の入力がない');
    const { original, replacement } = inputSchema.shape.body.shape;
    const max = core.SUGGESTION_TEXT_MAX_LENGTH;
    expect(contract.SUGGESTION_TEXT_MAX_LENGTH).toBe(max);
    const texts = [
      ...['', ' ', '　', '\u200b', 'を', ' を ', 'を\nを', 'を\rを', 'を\u2028を'],
      ...['あ'.repeat(max), 'あ'.repeat(max + 1), 'を\u202e', '\u2066を', 'を\u200f', 'を\u061c'],
    ];
    for (const text of texts) {
      const suggested = core.isSuggestedText(text);
      expect(original.safeParse(text).success, text).toBe(suggested);
      expect(replacement.safeParse(text).success, text).toBe(
        suggested && !core.hasDirectionMarks(text),
      );
    }
  });

  it('1 つのノートで頼んでおける原稿の確認の数と、頼まれた人の一覧で返す確認済みの数は同じ', () => {
    expect(contract.PEER_REVIEWS_MAX).toBe(core.PEER_REVIEWS_MAX);
    expect(contract.CONFIRMED_PEER_REVIEWS_LISTED).toBe(core.CONFIRMED_PEER_REVIEWS_LISTED);
  });

  it('レビューの結果を受け取れる時間は同じ', () => {
    expect(contract.REVIEW_MINUTES * 60_000).toBe(core.REVIEW_TTL_MS);
  });

  it('1 つの * を文字のままにする所（isPlainAsterisk）は、前後がどの種類の文字でも同じ', () => {
    const characters = ['', ' ', '　', '\n', 'a', '1', '１', '①', 'あ', '漢', '𠮷'];
    const symbols = ['.', '(', '$', '*', '_', '~', '「', '。', '・', '…', '→', '￥', '😀'];
    const all = [...characters, ...symbols];
    const plain = (isPlainAsterisk: typeof core.isPlainAsterisk) =>
      all.flatMap((inside) =>
        all
          .filter((outside) => isPlainAsterisk(inside, outside))
          .map((outside) => [inside, outside]),
      );
    expect(plain(core.isPlainAsterisk)).toEqual(plain(contract.isPlainAsterisk));
    expect(plain(core.isPlainAsterisk)).toContainEqual(['.', 'あ']);
  });

  it('ノートの題のリンク（[[題]]）の形は同じ', () => {
    expect(core.WIKILINK.source).toBe(
      new RegExp(String.raw`\[\[${contract.WIKILINK_TITLE}\]\]`).source,
    );
  });

  it('タグの表記のそろえ方（tagName）と比べる鍵（tagKey）、同じタグの残し方（uniqueTagNames）は同じ', () => {
    const tags = [
      ...['API', 'ａｐｉ', 'ｶﾞｲﾄﾞ', 'ガイド'.normalize('NFD'), '㍿', 'İ', 'ΟΔΟΣ', 'C++', '#C#'],
      ...[
        '  GitHub  Copilot ',
        'GitHub\u3000Copilot',
        'a\r\n\tb',
        'a¨b',
        'a\u0001b\u0085c',
        '\u0000',
        '',
      ],
    ];
    for (const tag of tags) {
      expect(contract.tagName(tag)).toBe(core.tagName(tag));
      expect(contract.tagKeyText(contract.tagKey(tag))).toBe(core.tagKeyText(core.tagKey(tag)));
    }
    const repeated = [...tags, 'api', 'github copilot', 'c++'];
    expect(contract.uniqueTagNames(repeated)).toEqual(core.uniqueTagNames(repeated));
    expect(contract.uniqueTagNames(repeated)).not.toContain('api');
  });
});
