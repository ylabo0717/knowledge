import { LINK_PREVIEW_MAX } from '@knowledge/contract';
import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { LinkPreview } from './api';
import { escapeHtml } from './file-cards';
import { newSearchPath } from './note-display';

export interface UnavailableLink {
  name: string;
  anchor: string;
}

/**
 * 本文の内部リンクの下見（読む画面で、リンク先の題・書いた人・日時・書き出しをその場で見る）。
 * 公開時の変換（packages/markdown）が、下見を付けるノートへのリンクのすぐ後ろに印
 * <span class="link-preview-slot" data-note-id="{ID}" data-label="{リンクの文字}"></span> を書いておく。
 * 読む画面は読む人の権限でリンク先をまとめて取り（GET /notes/link-previews）、読めたノートの印だけを「概要」のボタンにする。
 * 読めるかは読む人ごとに違い、あとから変わるので、カード（note-cards.ts）と同じく保存した HTML にはボタンを書かない。
 * どのリンクに付けるか（見出し・カード・画像のリンク・図の中は除く）は変換が HTML を木として見て決め、ここでは印の直前のリンクだけを扱う。
 * 印は無害化の後に足すので本文から偽れず、属性の値の中では " が逃がされるので、印の形は本物の要素としてしか現れない
 */
const SLOT =
  /<span class="link-preview-slot" data-note-id="([0-9a-f-]{36})" data-label="([^"]*)"><\/span>/g;

/** 本文の下見の印のリンク先（重複なし、出現順）。先頭の LINK_PREVIEW_MAX 件まで */
export function linkPreviewIds(html: string): string[] {
  const ids = new Set<string>();
  for (const m of html.matchAll(SLOT)) {
    if (ids.size === LINK_PREVIEW_MAX) break;
    ids.add(m[1] ?? '');
  }
  return [...ids];
}

/**
 * ノートの下見（題・書いた人・日時・書き出し）を、LINK_PREVIEW_MAX 件ずつに分けてまとめて取る（読めないノートは返らない）。
 * 本文の内部リンクの「概要」とノートのカードに使う。取れなかった回（API の不調）のノートは返さず、下見のために本文を落とさない
 */
export async function fetchLinkPreviews(
  ids: string[],
  find: (ids: string[]) => Promise<LinkPreview[]>,
): Promise<LinkPreview[]> {
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += LINK_PREVIEW_MAX) {
    chunks.push(unique.slice(i, i + LINK_PREVIEW_MAX));
  }
  return (await Promise.all(chunks.map((chunk) => find(chunk).catch(() => [])))).flat();
}

/**
 * 読めたノート（previews）の印を「概要」のボタンにし、照合で読めないと分かったものには検索のリンクを付ける。
 * ボタンは HTML に書くので、本文と一緒に出て、後から行が動かない。名前のリンクの文字は、変換が属性の値として逃がしたものをそのまま使う
 */
export function addLinkPreviewButtons(
  html: string,
  previews: readonly LinkPreview[],
  t: Words<'BodyCards'>,
  locale: Locale,
  review?: { checked: ReadonlySet<string>; unavailable: UnavailableLink[] },
): string {
  const readable = new Set(previews.map((p) => p.id));
  let start = 0;
  let output = '';
  for (const match of html.matchAll(SLOT)) {
    const [slot, id = '', label = ''] = match;
    const before = html.slice(start, match.index);
    start = match.index + slot.length;
    if (readable.has(id)) {
      output +=
        before +
        (`<button type="button" class="link-preview" lang="${locale}" data-note-id="${id}" ` +
          `aria-haspopup="dialog" aria-expanded="false" aria-label="${t('overviewOf', { label })}">${t('overview')}</button>`);
      continue;
    }
    if (!review?.checked.has(id)) {
      output += before;
      continue;
    }
    // 印は必ずリンクの直後にある。属性の中の > を飛ばして開始タグと終了タグだけを外し、強調などは残す。
    const open = Array.from(before.matchAll(/<a href="[^"]*"(?:[^">]|"[^"]*")*>/g)).at(-1);
    output +=
      open && before.endsWith('</a>')
        ? before.slice(0, open.index) + before.slice(open.index + open[0].length, -4)
        : before;
    // 属性用に逃がした記号を一度だけ戻し、検索語と一覧には元の文字を使う。
    const name = label.replace(/&#x(22|26|27|3c|3e|60);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    );
    const { unavailable } = review;
    const anchor = `unavailable-link-${unavailable.length + 1}`;
    unavailable.push({ anchor, name });
    output += `<a class="link-check" id="${anchor}" lang="${locale}" href="${escapeHtml(newSearchPath(name))}">${escapeHtml(t('unavailableLink', { name }))}</a>`;
  }
  return output + html.slice(start);
}
