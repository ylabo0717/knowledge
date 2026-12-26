import type { Locale } from 'next-intl';

/** 絵文字の表（名前と関連する語）と、名前での探し方。本文の補完（emoji-completion.ts）と、絵文字を選ぶ面が使う */

/** 表の 1 行 */
export interface EmojiEntry {
  emoji: string;
  /** 英語の名前（tada など）。補完は 1 つ目を候補に見せる */
  names: string[];
  /** 画面の言語での名前 */
  label: string;
  /** emojibase の群の番号（0 は顔、4 は食べ物など） */
  group: number;
  /** 探すときの名前（表の名前と EXTRA_WORDS を normalize したもの） */
  titles: string[];
  /** 関連する語（normalize したもの） */
  tags: string[];
}

/** これより新しい絵文字は、入っていない端末で四角になるので出さない */
const MAX_EMOJI_VERSION = 15;
/** 国と地域の旗。Windows では絵にならず、国旗は国の 2 文字、イングランドなどの旗（見えないタグ文字で書く）は黒い旗で出る */
const REGION_FLAG = /[\p{Regional_Indicator}\u{E0020}-\u{E007F}]/u;
/** 表の名前より先に当てたい、チャットや SNS でのふだんの言い方 */
const EXTRA_WORDS: Record<string, string[]> = {
  '🤔': ['考える'],
  '🥺': ['ぴえん'],
  '👍': ['いいね'],
  '😄': ['えがお'],
  '🤣': ['草', 'わろた', 'ウケる'],
  '😭': ['泣ける', 'ぱおん'],
  '🥹': ['尊い'],
  '😇': ['オワタ', '終わった', '詰んだ'],
  '🫠': ['しんどい', 'つらい', '無理'],
  '😱': ['やばい'],
  '💦': ['焦る'],
  '‼️': ['びっくりマーク'],
  '🫶': ['推し'],
  '🙌': ['最高'],
  '👏': ['すごい', 'さすが', 'えらい'],
  '💪': ['頑張る', 'がんばる', 'がんばれ'],
  '🫡': ['りょ'],
  '🙆': ['いいよ', '大丈夫'],
  '🙇': ['すみません', 'お疲れ様', 'おつかれ'],
  '🙏': ['ありがとう', 'お願い'],
  '💡': ['なるほど', 'ひらめいた'],
  '🎉': ['おめでとう'],
  '👀': ['確認', '見てる'],
  '✅': ['完了'],
  '🐛': ['バグ'],
  '🚀': ['リリース'],
};

/** 全角の英数字を半角に、大文字を小文字に、カタカナをひらがなにそろえる */
const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/**
 * 絵文字の表を読む。大きいので、初めて要るときに読む。
 * 本文は画面の言語によらず日本語でも書くので、日本語の名前ではどの言語の画面でも探せるようにし、画面の言語の名前を足す
 */
export async function loadEmoji(locale: Locale): Promise<EmojiEntry[]> {
  const [{ default: emoji }, { default: shortcodes }, english] = await Promise.all([
    import('emojibase-data/ja/data.json'),
    import('emojibase-data/en/shortcodes/github.json'),
    locale === 'en' ? import('emojibase-data/en/data.json') : null,
  ]);
  const translated = new Map(english?.default.map((e) => [e.hexcode, e]));
  return emoji.flatMap((e) => {
    const names = [shortcodes[e.hexcode] ?? []].flat();
    if (
      names.length === 0 ||
      e.group === undefined ||
      e.version > MAX_EMOJI_VERSION ||
      REGION_FLAG.test(e.emoji)
    ) {
      return [];
    }
    const own = translated.get(e.hexcode);
    const label = own?.label ?? e.label;
    const titles = [e.label, label, ...(EXTRA_WORDS[e.emoji] ?? [])].map(normalize);
    const tags = [...(e.tags ?? []), ...(own?.tags ?? [])].map(normalize);
    return [{ emoji: e.emoji, names, label, group: e.group, titles, tags }];
  });
}

/** 一致の近さ。小さいほど近く、一致しなければ Infinity */
function distance({ names, titles, tags }: EmojiEntry, query: string): number {
  if (names.includes(query) || titles.includes(query)) return 0;
  if (tags.includes(query)) return 1;
  const words = [...titles, ...tags];
  if ([...names, ...words].some((t) => t.startsWith(query))) return 2;
  // 英語の名前は語の頭（white_check_mark の check）、日本語は途中でも当てる
  if (names.some((n) => n.includes(`_${query}`))) return 3;
  return /[^\w+-]/.test(query) && words.some((w) => w.includes(query)) ? 4 : Infinity;
}

/** text で探した絵文字。近い順、同じ近さなら表の順に、limit 件まで並べる */
export function searchEmoji(entries: EmojiEntry[], text: string, limit: number): EmojiEntry[] {
  const query = normalize(text);
  // 英語の名前は語を _ でつなぐ（ice_cream）ので、空白で区切って打っても当てる
  const joined = query.replace(/\s+/g, '_');
  return entries
    .flatMap((entry) => {
      const rank = Math.min(distance(entry, query), distance(entry, joined));
      return rank === Infinity ? [] : [{ entry, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map(({ entry }) => entry);
}

/** 名前が name にそのまま一致する絵文字 */
export function emojiNamed(entries: EmojiEntry[], name: string): EmojiEntry[] {
  const query = normalize(name);
  return entries.filter((entry) => distance(entry, query) === 0);
}

/** 文に書かれた絵文字を見分ける表。キーは絵を出す印（異体字セレクター）を外した絵文字 */
export type WrittenEmoji = Map<string, Pick<EmojiEntry, 'emoji' | 'label'>>;

/** API（Node.js）が絵文字と見分けられる版。これより新しいものを送ると断られ、下書きの保存が止まる */
const API_EMOJI_VERSION = 17;

/** 絵を出す印は、付いていたり落ちていたりするので、外して比べる（❤ と ❤️） */
const withoutStyle = (text: string) => text.replaceAll('\uFE0F', '');

/** loadEmoji が外すもの（国と地域の旗、新しいもの）と肌の色を変えたものも含めて、API が受け取る絵文字の表を読む */
export async function loadWrittenEmoji(locale: Locale): Promise<WrittenEmoji> {
  const { default: emoji } = await (locale === 'en'
    ? import('emojibase-data/en/data.json')
    : import('emojibase-data/ja/data.json'));
  return new Map(
    emoji
      // 群のないものは、国旗を組む文字など、1 つでは絵文字にならない部品
      .filter((e) => e.group !== undefined)
      .flatMap((e) => [e, ...(e.skins ?? [])])
      .filter((e) => e.version <= API_EMOJI_VERSION)
      .map((e) => [withoutStyle(e.emoji), { emoji: e.emoji, label: e.label }]),
  );
}

/** text に書かれた絵文字。出てくる順に、重なりを除いて並べる */
export function emojiWrittenIn(known: WrittenEmoji, text: string) {
  // 1 文字ずつ丸ごと比べる。表にない絵文字（Texas の旗など）を、その部品の絵文字（黒い旗）と取り違えないため
  const characters = [...new Intl.Segmenter().segment(text)];
  return [...new Set(characters.flatMap(({ segment }) => known.get(withoutStyle(segment)) ?? []))];
}
