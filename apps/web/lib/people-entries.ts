/**
 * 並べて入れた人（名前・ユーザー名・メールアドレス）を 1 人ずつに分ける。改行・タブ・読点・カンマ・セミコロンで区切り、
 * 前後の空白と、同じものの重なりを除く。メールの宛先の形（山田 <yamada@example.com>）は、アドレスだけを使う
 */
export function splitPeople(text: string): string[] {
  const parts = text
    // "山田, 花子" <…> のように囲んだ名前の中では区切らない。アドレスだけで探せるので、名前は捨てる
    .replace(/"[^"\n]*"(?=\s*<)/g, '')
    .split(/[\n\r\t,、，;；]/)
    .map((part) => (/<([^<>\s]+@[^<>\s]+)>/.exec(part)?.[1] ?? part).trim());
  return [...new Set(parts.filter((part) => part !== ''))];
}
