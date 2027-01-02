import type { z } from 'zod';

/** 欄の文字を separator で区切って並びにする。空は除き、重なりは 1 つにする。1 つの形は契約（item）で確かめ、合わなければ書いたままを返す */
export function listFromText(
  text: string,
  separator: RegExp,
  item: z.ZodType<string>,
): { items: string[] } | { invalid: string } {
  const items = new Set<string>();
  for (const part of text.split(separator)) {
    const written = part.trim();
    if (written === '') continue;
    const { data } = item.safeParse(written);
    if (data === undefined) return { invalid: written };
    items.add(data);
  }
  return { items: [...items] };
}
