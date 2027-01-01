/** メールの宛先の形（山田 <yamada@example.com>）の、アドレスのところ */
const ADDRESSED = /<([^<>\s]+[@＠][^<>\s]+)>/;
const isName = (part = '') => /^[^<>、@＠]+$/.test(part.trim());

/**
 * 並べて入れた人（名前・ユーザー名・メールアドレス）を 1 人ずつに分ける。改行・タブ・読点・カンマ・セミコロンで区切り、
 * 前後の空白と、同じものの重なりを除く。メールの宛先の形は、アドレスだけを使う
 */
export function splitPeople(text: string): string[] {
  const parts = text
    // "山田, 花子" <…> のように囲んだ名前の中では区切らない。アドレスだけで探せるので、名前は捨てる
    .replace(/"[^"\n]*"(?=\s*<)/g, '')
    .split(/[\n\r\t;；]/)
    .flatMap((line) => withoutSurnames(line.split(/[,，]/)))
    .flatMap((part) => part.split('、'))
    .map((part) => (ADDRESSED.exec(part)?.[1] ?? part).trim());
  return [...new Set(parts.filter((part) => part !== ''))];
}

/**
 * 囲まずに「姓, 名 <アドレス>」と書いた宛先の、姓を除く。1 人に数えると、同じ姓の別の人を足しかねない。
 * 名前が 2 つ以上続いたあとのアドレスは、名前を並べたものとみなして除かない
 */
const withoutSurnames = (parts: string[]) =>
  parts.filter(
    (part, i) =>
      !isName(part) ||
      isName(parts[i - 1]) ||
      !ADDRESSED.test(parts[i + 1] ?? '') ||
      (parts[i + 1] ?? '').trim().startsWith('<'),
  );
