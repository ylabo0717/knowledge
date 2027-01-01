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
