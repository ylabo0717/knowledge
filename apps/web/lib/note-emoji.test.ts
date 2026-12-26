import { noteEmoji } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { type EmojiEntry, loadEmoji } from './emoji-table';
import { DEFAULT_NOTE_EMOJI, emojiIn, NOTE_EMOJI_CATEGORIES } from './note-emoji';

const table = await loadEmoji('ja');
const listed = (name: (typeof NOTE_EMOJI_CATEGORIES)[number]['name'], entries = table) =>
  emojiIn(name, entries)?.map(({ emoji }) => emoji) ?? [];
const names = NOTE_EMOJI_CATEGORIES.map(({ name }) => name);

describe('ノートの絵文字の分類', () => {
  it('選べる絵文字はどれも API が受け取る形（絵文字 1 文字）', () => {
    const refused = [DEFAULT_NOTE_EMOJI, ...names.flatMap((name) => listed(name))].filter(
      (emoji) => !noteEmoji.safeParse(emoji).success,
    );
    expect(refused).toEqual([]);
  });

  it.each(names)('「%s」に絵文字があり、同じ絵文字を二度並べない', (name) => {
    const emoji = listed(name);
    expect(emoji.length).toBeGreaterThan(0);
    expect(new Set(emoji).size).toBe(emoji.length);
  });

  it('探せる絵文字はどれも、「おすすめ」のほかの 1 つの分類から選べる', () => {
    const rest = names.filter((name) => name !== 'recommended').flatMap((name) => listed(name));
    expect(rest.toSorted()).toEqual(table.map(({ emoji }) => emoji).toSorted());
  });

  it('Windows で絵にならない国と地域の旗は並べない', () => {
    const symbols = listed('symbols');
    expect(symbols).toContain('🏁');
    expect(
      symbols.filter((emoji) => /[\p{Regional_Indicator}\u{E0020}-\u{E007F}]/u.test(emoji)),
    ).toEqual([]);
  });

  it('「おすすめ」は表がなくても並び、表を読むと名前が付く', () => {
    const first = (entries: EmojiEntry[] | null) => emojiIn('recommended', entries)?.[0];
    expect(first(null)).toEqual({ emoji: '📝' });
    expect(first(table)).toEqual({ emoji: '📝', label: '鉛筆とメモ' });
    expect(emojiIn('recommended', table)?.filter(({ label }) => label === undefined)).toEqual([]);
    expect(emojiIn('food', null)).toBeNull();
  });
});
