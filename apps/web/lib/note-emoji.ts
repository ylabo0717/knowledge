import type { EmojiEntry } from './emoji-table';

/**
 * ノートの絵文字（書く画面で選ぶもの）。一覧に並べるのは絵文字の表（emoji-table.ts の loadEmoji）にあるもので、
 * 多くの端末で絵にならないものは外してある。一覧にないものは、検索欄に絵文字そのものを入れて選ぶ（emojiWrittenIn）。
 * 分類は探しやすさのためのまとまりで、API には送らない
 */

/** 絵文字を選んでいないノートのカードの札と、読む画面の題の上に出す絵文字 */
export const DEFAULT_NOTE_EMOJI = '📝';

/**
 * 「おすすめ」。仕事のノートに合うものを、文書・技術・考え・人・自然・食べ物・道具の順に並べる。
 * 表を読まなくても出せるので、開いてすぐ選べ、表を読めないときも選べる
 */
const RECOMMENDED = [
  ...['📝', '📄', '📑', '📋', '📊', '📒', '📚', '🗂️', '🔖'],
  ...['💻', '⚙️', '🧰', '🐛', '🔧', '🗄️', '🔐', '📦', '🚀'],
  ...['💡', '🔍', '🧭', '🎯', '✅', '⚠️', '❓', '📌', '🧪'],
  ...['👥', '🙋', '🤝', '🗣️', '💬', '📣', '🎓', '🏢'],
  ...['🌱', '🌳', '🌊', '🔥', '☀️', '🌙', '⛰️', '🐱'],
  ...['☕', '🍵', '🍙', '🍜', '🍰', '🍺', '🍎', '🍻'],
  ...['📎', '✏️', '📐', '🔔', '🗓️', '🏷️', '🔗', '🧹'],
];

/** 面に並べる絵文字。label は画面の言語での名前で、表を読むまでは分からない */
export interface NoteEmojiOption {
  emoji: string;
  label?: string | undefined;
}

/**
 * 分類（切り替えに出す順）。name は名前の文言（EmojiPicker の category）のキー、icon は切り替えに出す絵文字、
 * groups は並べる表の群（EmojiEntry の group）。「おすすめ」は表の群でなく RECOMMENDED を並べる。
 * 旗は、国と地域の旗を除くと 8 個だけなので「記号」に入れる
 */
export const NOTE_EMOJI_CATEGORIES = [
  { name: 'recommended', icon: '⭐', groups: [] },
  { name: 'faces', icon: '😀', groups: [0] },
  { name: 'people', icon: '👋', groups: [1] },
  { name: 'nature', icon: '🐱', groups: [3] },
  { name: 'food', icon: '🍎', groups: [4] },
  { name: 'places', icon: '🚗', groups: [5] },
  { name: 'events', icon: '🎉', groups: [6] },
  { name: 'objects', icon: '💡', groups: [7] },
  { name: 'symbols', icon: '🔣', groups: [8, 9] },
] as const;

export type NoteEmojiCategory = (typeof NOTE_EMOJI_CATEGORIES)[number]['name'];

/** 分類 name に並べる絵文字。table は絵文字の表で、まだなければ null。表がないと並べられない分類は null を返す */
export function emojiIn(
  name: NoteEmojiCategory,
  table: EmojiEntry[] | null,
): NoteEmojiOption[] | null {
  if (name === 'recommended') {
    return RECOMMENDED.map((emoji) => ({
      emoji,
      label: table?.find((entry) => entry.emoji === emoji)?.label,
    }));
  }
  const groups: readonly number[] =
    NOTE_EMOJI_CATEGORIES.find((category) => category.name === name)?.groups ?? [];
  return table?.filter(({ group }) => groups.includes(group)) ?? null;
}
