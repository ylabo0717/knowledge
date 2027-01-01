import { Parser } from 'htmlparser2';
import { decodePlainText } from '../pdf/plain-text.js';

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
 * 読む入れ子の深さの上限。Parser は開いている要素を配列の先頭に足し引きするので、手間が深さに比例する。
 * 上限がないと、閉じないタグだけの 512 KB のページで、ほかのジョブ（通知や索引の更新）まで数秒止められる
 */
const MAX_DEPTH = 256;

/**
 * 共有用の情報（Open Graph など）を読み取る。題がなければ title 要素を使う。
 * 木を作らず、頭から 1 回だけ読む。途中で切れた HTML も、読めた所までを使う。入れ子が MAX_DEPTH を超えたら、そこで読むのをやめる
 */
export function readPageMeta(html: string): PageMeta {
  const metas = new Map<string, string>();
  let titleText: string | null = null;
  let inTitle = false;
  let depth = 0;
  const parser = new Parser({
    onopentag(tag, { property, name, content }) {
      if (++depth > MAX_DEPTH) return parser.pause();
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
      depth--;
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

/** ページのバイト列を文字にする。文字コードは、BOM、Content-Type、先頭の meta の順に見て、なければ中身から見分ける */
export function decodePage(bytes: Uint8Array, contentType: string): string {
  const head = Buffer.from(bytes.subarray(0, CHARSET_PRESCAN)).toString('latin1');
  if (/^(?:\xef\xbb\xbf|\xff\xfe|\xfe\xff)/.test(head)) return decodePlainText(bytes);
  const inHead = decoderNamed(/<meta[^>]{0,200}charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head)?.[1]);
  const decoder =
    decoderNamed(/charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1]) ??
    // ASCII として meta を読めたページは UTF-16 ではない。HTML の規格も、meta の utf-16 は UTF-8 と読む
    (inHead?.encoding.startsWith('utf-16') ? new TextDecoder() : inHead);
  return decoder?.decode(bytes) ?? decodePlainText(bytes);
}

/** 宣言された名前の文字コードを読むもの。宣言がないか、知らない名前なら undefined */
function decoderNamed(label: string | undefined): TextDecoder | undefined {
  try {
    return label === undefined ? undefined : new TextDecoder(label);
  } catch {
    return undefined;
  }
}
