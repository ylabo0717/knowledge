/**
 * ほかの文を続ける前に、文の終わりを閉じる。2 文以上の文言には初めから付いているので、重ねない。
 * 英語の文にはピリオドを、日本語の文（API が返すわけも）には句点を付ける。文どうしの空きは、続ける文言のほうが持つ
 */
export const endSentence = (text: string): string => {
  if (/[。.!?]$/.test(text)) return text;
  return /\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Han}/u.test(text)
    ? `${text}。`
    : `${text}.`;
};
