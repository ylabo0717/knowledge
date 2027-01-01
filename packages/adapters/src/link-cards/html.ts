import { Parser } from 'htmlparser2';

/** ページの HTML から読み取ったもの。文字は書かれたままで、長さや空白は整えていない */
export interface PageMeta {
  title: string | null;
  description: string | null;
  /** 画像の URL。相対のまま返すことがある */
  image: string | null;
}

/** 題・説明・画像を書く meta の名前。先に並べたものを優先する */
const SOURCES = {
  title: ['og:title', 'twitter:title'],
  description: ['og:description', 'twitter:description', 'description'],
  image: ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'],
} as const;

/**
 * 共有用の情報（Open Graph など）を読み取る。題がなければ title 要素を使う。
 * 木を作らず、頭から 1 回だけ読む。木を作ると、入れ子の多い HTML で時間のかかる読み方になる。途中で切れた HTML も、読めた所までを使う
 */
export function readPageMeta(html: string): PageMeta {
  const metas = new Map<string, string>();
  let titleText: string | null = null;
  let inTitle = false;
  const parser = new Parser({
    onopentag(tag, { property, name, content }) {
      // svg の中の title と取り違えないよう、本文に入ったら、そのあとの title は読まない
      if (tag === 'body') titleText ??= '';
      if (tag === 'title' && titleText === null) {
        inTitle = true;
        titleText = '';
      }
      const key = (property ?? name)?.trim().toLowerCase();
      if (tag === 'meta' && key && content?.trim() && !metas.has(key)) metas.set(key, content);
    },
    ontext(text) {
      if (inTitle) titleText += text;
    },
    onclosetag(tag) {
      if (tag === 'title') inTitle = false;
    },
  });
  parser.end(html);
  const first = (names: readonly string[]) =>
    names.map((name) => metas.get(name)).find((value) => value !== undefined) ?? null;
  return {
    title: first(SOURCES.title) ?? (titleText || null),
    description: first(SOURCES.description),
    image: first(SOURCES.image),
  };
}

/** 文字コードの宣言を探す、先頭のバイト数（HTML の規格と同じ） */
const CHARSET_PRESCAN = 1024;

/** ページのバイト列を文字にする。文字コードは、BOM、Content-Type、先頭の meta の順に見て、なければ UTF-8 とみなす */
export function decodePage(bytes: Uint8Array, contentType: string): string {
  const head = Buffer.from(bytes.subarray(0, CHARSET_PRESCAN)).toString('latin1');
  const bom = head.startsWith('\xef\xbb\xbf')
    ? 'utf-8'
    : head.startsWith('\xff\xfe')
      ? 'utf-16le'
      : head.startsWith('\xfe\xff')
        ? 'utf-16be'
        : undefined;
  const label =
    bom ??
    /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]{0,200}charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head)?.[1] ??
    'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}
