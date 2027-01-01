/** メールの宛先の形（山田 <yamada@example.com>）の、アドレスのところ */
const ADDRESSED = /<([^<>\s]+[@＠][^<>\s]+)>/;
const isName = (part = '') => /^[^<>、@＠]+$/.test(part.trim());
const withoutSpaces = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s/g, '');

/** カンマのあとに「名 <アドレス>」が続き、その人の姓か、並べた別の人かを、文字だけでは決められない名前 */
interface MaybeSurname {
  name: string;
  given: string;
  address: string;
}

/**
 * 並べて入れた人（名前・ユーザー名・メールアドレス）を 1 人ずつに分ける。改行・タブ・読点・カンマ・セミコロンで区切り、
 * 前後の空白と、同じものの重なりを除く。メールの宛先の形は、アドレスだけを使う。
 * 姓かもしれない名前は entries に入れず、maybeSurnames に分ける（1 人に数えると、同じ姓の別の人を足しかねない）
 */
export function splitPeople(text: string): { entries: string[]; maybeSurnames: MaybeSurname[] } {
  const maybeSurnames: MaybeSurname[] = [];
  const parts = text
    // "山田, 花子" <…> のように囲んだ名前の中では区切らない。アドレスだけで探せるので、名前は捨てる
    .replace(/"[^"\n]*"(?=\s*<)/g, '')
    .split(/[\n\r\t;；]/)
    .flatMap((line) => {
      const parts = line.split(/[,，]/);
      return parts.filter((part, i) => {
        // 名前が 2 つ以上続いたあとのアドレスは、名前を並べたものとみなす
        if (!isName(part) || isName(parts[i - 1])) return true;
        const [given = '', address] = (parts[i + 1] ?? '').split(ADDRESSED);
        if (address === undefined || given.trim() === '') return true;
        maybeSurnames.push({ name: part.trim(), given, address });
        return false;
      });
    })
    .flatMap((part) => part.split('、'))
    .map((part) => (ADDRESSED.exec(part)?.[1] ?? part).trim());
  return { entries: [...new Set(parts.filter((part) => part !== ''))], maybeSurnames };
}

/** アドレスで見つかった人の表示名が、その姓と名を合わせたものか（姓と名の順は問わない） */
export const isSurnameOf = (
  { name, given }: Pick<MaybeSurname, 'name' | 'given'>,
  displayName: string,
) =>
  [name + given, given + name].some((full) => withoutSpaces(full) === withoutSpaces(displayName));
