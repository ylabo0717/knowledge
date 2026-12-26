import { noteEmoji } from '@knowledge/contract';
import { expect, it } from 'vitest';
import { emojiWrittenIn, loadEmoji, loadWrittenEmoji, searchEmoji } from './emoji-table';

it('空白で区切った英語の名前は、題の途中に当たっても、名前にそのまま一致するものとして先頭に出す', async () => {
  const [first] = searchEmoji(await loadEmoji('en'), 'raising hand', 5);
  expect(first?.emoji).toBe('🙋');
});

it('打ち込んで選べる絵文字はどれも、API が受け取る。一覧に並ぶものはすべて含む', async () => {
  const known = await loadWrittenEmoji('ja');
  const emoji = [...known.values()].map((e) => e.emoji);
  expect(emoji.filter((e) => !noteEmoji.safeParse(e).success)).toEqual([]);
  const listed = (await loadEmoji('ja')).map((e) => e.emoji);
  expect(listed.filter((e) => !emoji.includes(e))).toEqual([]);
});

it.each([
  ['API がまだ知らない新しい絵文字', '\u{1FAF9}'],
  ['その肌の色を変えたもの', '\u{1FAF9}\u{1F3FD}'],
  ['正式な絵文字にない旗（Texas）', '🏴\u{E0075}\u{E0073}\u{E0074}\u{E0078}\u{E007F}'],
  ['正式な絵文字にない家族', '👨🏽‍👩🏽‍👧🏽'],
  ['旗を組む文字の余り', '\u{1F1EF}'],
  ['数字や記号', '1#*'],
])('%s は、絵文字とみなさない。部品の絵文字も出さない', async (_kind, text) => {
  expect(emojiWrittenIn(await loadWrittenEmoji('ja'), text)).toEqual([]);
});
