import {
  CompletionContext,
  type CompletionSource,
  insertCompletionText,
} from '@codemirror/autocomplete';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';
import { emojiCompletionSource } from './emoji-completion';
import { loadEmoji } from './emoji-table';
import { noteSyntax } from './markdown-syntax';
import { parsed } from './testing/parsed-state';

/** カーソルを「«»」で書いた文書で、打ち込んだときと同じく補完を求める。出なければ null */
async function complete(input: string, source: CompletionSource = emojiCompletionSource('ja')) {
  const pos = input.indexOf('«»');
  const state = parsed(
    EditorState.create({
      doc: input.replace('«»', ''),
      selection: { anchor: pos },
      extensions: [markdown({ extensions: noteSyntax })],
    }),
  );
  const result = await source(new CompletionContext(state, pos, false));
  if (result === null) return null;
  return {
    labels: result.options.map((o) => o.label),
    /** 先頭の候補を選んだあとの文書 */
    pickFirst() {
      const apply = result.options[0]?.apply;
      if (typeof apply !== 'string') throw new Error('候補がない');
      const next = state.update(insertCompletionText(state, apply, result.from, result.to ?? pos));
      const head = next.state.selection.main.head;
      const text = next.state.doc.toString();
      return `${text.slice(0, head)}«»${text.slice(head)}`;
    },
  };
}

describe(': で絵文字を補完する', () => {
  it.each([
    ['行の頭', ':tada«»', '🎉«»'],
    ['空白のあと', '公開しました :tada«» です', '公開しました 🎉«» です'],
    ['句読点・括弧のあと', '公開しました。:tada«»', '公開しました。🎉«»'],
    ['かっこの中', '（:tada«»）', '（🎉«»）'],
    ['前の絵文字のあと', '🎉:rocket«»', '🎉🚀«»'],
    ['肌の色を付けた絵文字のあと', '👍🏻:rocket«»', '👍🏻🚀«»'],
    ['囲み数字のあと', '1️⃣:rocket«»', '1️⃣🚀«»'],
    ['リストと見出しの中', '- :white_check«»', '- ✅«»'],
    ['記号の名前', ':+1«»', '👍«»'],
    ['大文字', ':TADA«»', '🎉«»'],
    ['全角のコロン', '：ロケット«»', '🚀«»'],
    ['閉じのコロンまで打った', ':tada:«»', '🎉«»'],
    ['日本語の名前も閉じのコロンまで打った', '：ろけっと：«»', '🚀«»'],
    ['日本語のすぐあとは、閉じのコロンまで打ったとき', 'できた:tada:«»', 'できた🎉«»'],
    ['閉じたコードのあと', '`a` :tada«»', '`a` 🎉«»'],
    ['値段の $ のあと', '$100 :tada«»', '$100 🎉«»'],
  ])('%s: 選ぶと絵文字そのものに置き換える', async (_name, input, expected) => {
    expect((await complete(input))?.pickFirst()).toBe(expected);
  });

  it('英語の名前の途中の語でも、日本語の名前・関連する語でも探せる', async () => {
    expect((await complete(':face«»'))?.labels.length).toBeGreaterThan(1);
    expect((await complete(':ろけっと«»'))?.labels[0]).toBe('🚀 rocket');
  });

  it('英語の画面では、英語でも日本語でも探せて、候補に英語の名前を添える', async () => {
    const source = emojiCompletionSource('en');
    expect((await complete(':ロケット«»', source))?.labels[0]).toBe('🚀 rocket');
    expect((await complete(':ぴえん«»', source))?.labels[0]).toBe('🥺 pleading_face');
    expect((await complete(':launch«»', source))?.labels).toContain('🚀 rocket');
    expect((await loadEmoji('en')).find((e) => e.emoji === '🚀')?.label).toBe('rocket');
    expect((await loadEmoji('ja')).find((e) => e.emoji === '🚀')?.label).toBe('ロケット');
  });

  it.each([
    ['考える', '🤔'],
    ['ぴえん', '🥺'],
    ['いいね', '👍'],
    ['えがお', '😄'],
    ['草', '🤣'],
    ['わろた', '🤣'],
    ['ウケる', '🤣'],
    ['泣ける', '😭'],
    ['ぱおん', '😭'],
    ['尊い', '🥹'],
    ['オワタ', '😇'],
    ['終わった', '😇'],
    ['詰んだ', '😇'],
    ['しんどい', '🫠'],
    ['つらい', '🫠'],
    ['無理', '🫠'],
    ['やばい', '😱'],
    ['焦る', '💦'],
    ['びっくりマーク', '‼️'],
    ['推し', '🫶'],
    ['最高', '🙌'],
    ['すごい', '👏'],
    ['さすが', '👏'],
    ['えらい', '👏'],
    ['頑張る', '💪'],
    ['がんばる', '💪'],
    ['がんばれ', '💪'],
    ['りょ', '🫡'],
    ['いいよ', '🙆'],
    ['大丈夫', '🙆'],
    ['すみません', '🙇'],
    ['お疲れ様', '🙇'],
    ['おつかれ', '🙇'],
    ['ありがとう', '🙏'],
    ['お願い', '🙏'],
    ['なるほど', '💡'],
    ['ひらめいた', '💡'],
    ['おめでとう', '🎉'],
    ['確認', '👀'],
    ['見てる', '👀'],
    ['完了', '✅'],
    ['バグ', '🐛'],
    ['リリース', '🚀'],
  ])('ふだんの言い方「%s」で %s を先頭に出す', async (word, emoji) => {
    expect((await complete(`:${word}«»`))?.pickFirst()).toBe(`${emoji}«»`);
  });

  it('名前がそのまま一致するものを先頭に、20 件まで出す', async () => {
    const labels = (await complete(':heart«»'))?.labels ?? [];
    expect(labels[0]).toBe('❤️ heart');
    expect(labels).toHaveLength(20);
  });

  it('Windows で絵にならない国と地域の旗と、古い端末にない新しい絵文字は出さない', async () => {
    const emoji = (await loadEmoji('ja')).map((e) => e.emoji);
    expect(emoji).toContain('🎉');
    expect(emoji).not.toContain('🇯🇵');
    expect(emoji).not.toContain('🫩');
  });
});

describe('絵文字の候補を出さないところ', () => {
  it.each([
    ['コロンだけ', '次のとおり :«»'],
    ['英字 1 文字', ':D«»'],
    ['一致しない名前', ':zzzz«»'],
    ['URL の始まり', 'https:«»'],
    ['URL のポート', 'http://localhost:100«»'],
    ['URL のパス', 'https://example.com/:tada:«»'],
    ['URL の検索条件', 'https://example.com/?q=:tada:«»'],
    ['山かっこの URL の日本語のパス', '<https://example.com/特別:tada:«»>'],
    ['山かっこの URL', '<https://example.com/a:tada:«»>'],
    ['書きかけのリンクの行き先', '[x](:tada«»'],
    ['リンクの行き先', '[x](/a（:tada«»)'],
    ['リンクの題名', '[x](/a "b :tada«»")'],
    ['画像の行き先', '![x](/files/a:tada:«»)'],
    ['リンクの定義', '[x]: https://example.com/a:tada:«»'],
    ['行の中のコード', '`a :tada«»`'],
    ['閉じていない行の中のコード', '`a :tada«»'],
    ['コードブロック', '```yaml\na: 1\n:tada«»\n```'],
    ['閉じていないコードブロック', '```ruby\n:tada«»'],
    ['引用の中のコードブロック', '> ```\n> :tada«»\n> ```'],
    ['字下げのコード', 'a\n\n    :tada«»'],
    ['HTML のタグの中', '<a title=":tada" :tada«»>'],
    ['書きかけの HTML のタグ', 'a <b title=" :tada«»'],
    ['HTML のコメント', '<!-- :tada«» -->'],
    ['行の中の数式', '$f :tada«»$'],
    ['書きかけの数式', '$f :tada«»'],
    ['数式のブロック', '$$\nf\n:tada«»\n$$'],
    ['$ を含む $$ の数式', '$$a$ :tada«» $$'],
    ['引用の中の数式のブロック', '> $$\n> :tada«»\n> $$'],
    ['リストの中の数式のブロック', '- $$\n  :tada«»\n  $$'],
    ['説明の文字を添えて開いた数式のブロック', '$$ a\n$$ b\n:tada«»\n$$'],
    ['引用のすぐ下の数式のブロック', '> a\n$$\n:tada«»'],
    ['リストのすぐ下の数式のブロック', '- a\n$$\n:tada«»'],
    ['引用の行の $$ では閉じない数式のブロック', '$$\n> $$\n:tada«»'],
    ['引用のすぐ下で少し下げた数式のブロック', '> a\n  $$\n:tada«»'],
    ['リストのすぐ下で少し下げた数式のブロック', '- a\n $$\n:tada«»'],
    ['リストの数式の中の > $$', '- $$\n  > $$\n  :tada«»'],
    ['引用の数式の中の > > $$', '> $$\n> > $$\n> :tada«»'],
    ['$ を多く使って開いた数式の中の $$', '$$$\n$$\n:tada«»'],
    ['数式のすぐ下の字下げのコード', '$$\nx\n$$\n    :tada«»'],
    ['書きかけの [[リンク]]', '[[設計 :tada«»'],
    ['時刻', '10:30«»'],
    ['項目名と値', 'status:ok«»'],
    ['日本語の項目名と値', '状態:完了«»'],
    ['日本語の項目名と全角のコロン', '状態：完了«»'],
    ['メッセージの囲み', ':::message«»'],
    ['折りたたみの囲み', ':::details«»'],
    ['表の区切り', '| a |\n| :--«»'],
    ['名前空間', 'std::tada:«»'],
  ])('%s', async (_name, input) => {
    expect(await complete(input)).toBeNull();
  });

  it.each([
    ['引用', '> $$\n> x\n\n:tada«»'],
    ['空行を挟まない引用', '> $$\n> x\n:tada«»'],
    ['空行を挟まないリスト', '- $$\n  x\n:tada«»'],
    ['リスト', '- $$\n  x\n\n:tada«»'],
    ['閉じたリスト', '- $$\n  x\n  $$\n\n:tada«»'],
  ])('%s の中の数式のブロックは、閉じていなくてもその外の本文に及ばない', async (_name, input) => {
    expect((await complete(input))?.labels[0]).toBe('🎉 tada');
  });

  it.each([
    ['リンク', '[x](/a) [y](/b) :tada«»'],
    ['HTML のタグ', '<b>a</b> 1 < 2 :tada«»'],
    ['コードの中の書きかけの記法', '`[[` と `](` と `<a` :tada«»'],
    ['数式', '$x$ と $$y$$ :tada«»'],
  ])('同じ行の前に閉じた%sがあっても候補を出す', async (_name, input) => {
    expect((await complete(input))?.labels[0]).toBe('🎉 tada');
  });

  it('コードの中の $$ は、あとの本文を数式とみなす理由にしない', async () => {
    expect((await complete('```\n$$\n```\n\n:tada«»'))?.labels[0]).toBe('🎉 tada');
    expect((await complete('$$\nf\n$$\n\n:tada«»'))?.labels[0]).toBe('🎉 tada');
  });
});

it('絵文字の表は候補が要るまで読まず、読めなければ候補を出さずに次の入力で読み直す', async () => {
  const load = vi.fn(loadEmoji).mockRejectedValueOnce(new Error('読めない'));
  const source = emojiCompletionSource('ja', load);
  await complete('https://example.com:tada«»', source);
  expect(load).not.toHaveBeenCalled();
  expect(await complete(':tada«»', source)).toBeNull();
  expect((await complete(':tada«»', source))?.labels[0]).toBe('🎉 tada');
});
