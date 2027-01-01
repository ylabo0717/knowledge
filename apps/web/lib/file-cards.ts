import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { AttachmentDetail } from './api';
import { attachmentPath } from './attachment-path';

/**
 * 本文のファイルのカード（段落に添付ファイルへのリンクだけを書いたもの）と、埋め込み（画像の書き方で、画像でないファイルだけを書いたもの）。
 * 公開時の変換（packages/markdown）は印 <p class="file-card-slot"><a href="/files/{ID}/{名前}">文字</a></p>（埋め込みは file-embed-slot）だけを書き、
 * PDF・Word・PowerPoint の表紙やページ数、HTML の表示は、読む人ごとに読めるかが違ってあとから（ジョブ処理が読むか変換し終えると）変わるので、画面が読むときに埋める
 */

/**
 * 印。公開時の変換がリンクを href と文字だけに作り直すので、それ以外の形（属性や要素を持つもの）は印と見なさない。
 * 文字の < と属性の値の " は逃がしてあるので、印の終わりを偽れない
 */
const SLOT =
  /<p class="file-(card|embed)-slot"><a href="(\/files\/([0-9a-f-]{36})\/[^"?#]+)">([^<]*)<\/a><\/p>/g;

const INLINE =
  /(?<!<p class="file-(?:card|embed)-slot">)<a href="(\/files\/([0-9a-f-]{36})\/[^"?#/]+)">([^<]*)<\/a>/g;

/** 取得件数の上限に達してもカードや埋め込みを押し出さないよう、行内リンクはその後で数える */
export function fileCardIds(html: string): string[] {
  const ids = new Set<string>();
  for (const match of html.matchAll(SLOT)) if (match[3]) ids.add(match[3]);
  for (const match of html.matchAll(INLINE)) if (match[2]) ids.add(match[2]);
  return [...ids];
}

/** 変換した HTML の属性の値を、書いた文字に戻す。変換は記号を 16 進の番号で書く（& は &#x26;、' は &#x27;） */
export const unescapeAttribute = (html: string): string =>
  html.replace(/&#x(22|26|27|3c|3e|60);/gi, (_, hex: string) =>
    String.fromCodePoint(Number.parseInt(hex, 16)),
  );

export const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

/** 公開時の変換が文字として逃がした（" だけはそのままの）文字を、属性の値にする。そのまま入れると、属性を足せてしまう */
export const escapedAttribute = (text: string): string => text.replaceAll('"', '&quot;');

/** 種類の短い名前。Office と PDF はなじみのある名前 */
const KIND_LABELS: Record<string, string> = {
  'application/pdf': 'PDF',
  'application/msword': 'Word',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'application/vnd.ms-excel': 'Excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel',
  'application/vnd.ms-powerpoint': 'PowerPoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint',
  'text/html': 'HTML',
};

/** 種類の短い名前。製品の名前でないものは「テキスト」か「ファイル」。カードとビューアの画面で使う */
export function kindLabel(contentType: string, t: Words<'BodyCards'>): string {
  if (contentType.startsWith('video/')) return t('kind.video');
  return KIND_LABELS[contentType] ?? t(contentType === 'text/plain' ? 'kind.text' : 'kind.file');
}

/** バイト数を、人が読む大きさ（KB・MB は 1024 ごと、小数 1 桁）にする */
export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = size / 1024;
  let unit = 0;
  // 丸めた値で単位を決める（1023.95 KB 以上を「1024.0 KB」でなく「1.0 MB」にする）
  while (Number(value.toFixed(1)) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

type FileNumber = { attribute: string; prefix: string };

function cardName(file: AttachmentDetail, label: string) {
  const filename = file.filename.replaceAll('&', '&#x26;').replaceAll('<', '&#x3C;');

  return { filename, alias: label.trim() && label !== filename ? label : '' };
}

/**
 * 読む人が見分けられないのは、表示する名前と丸めたサイズが重なるリンクとカード。中身を直接表示する埋め込みは除く。
 * 同じ資料を何度参照しても同じ番号で呼べるよう、取得順にかかわらず、本文で初めて現れた順に ID ごとに番号を付ける。
 */
function fileNumbersInDocumentOrder(
  html: string,
  files: ReadonlyMap<string, AttachmentDetail>,
  t: Words<'BodyCards'>,
): Map<string, FileNumber> {
  if (files.size < 2) return new Map();
  const groups = new Map<string, Set<string>>();
  const first = new Map<string, number>();
  const add = (id: string, label: string, index: number, shape?: string) => {
    const file = files.get(id);
    if (!file) return;
    if (shape && file.contentType === 'text/html') return;
    if (
      shape === 'embed' &&
      (viewerPages(file) ||
        file.contentType.startsWith('video/') ||
        file.contentType.startsWith('image/'))
    )
      return;
    let name = label;
    if (shape) {
      const { filename, alias } = cardName(file, label);
      name = `${filename} ${alias}`;
    }
    const key = `${formatBytes(file.size)} ${name.trim().replace(/\s+/g, ' ')}`;
    const ids = groups.get(key) ?? new Set<string>();
    groups.set(key, ids.add(id));
    first.set(id, Math.min(index, first.get(id) ?? index));
  };
  for (const match of html.matchAll(INLINE)) {
    const [, , id = '', label = ''] = match;
    add(id, label, match.index);
  }
  for (const match of html.matchAll(SLOT)) {
    const [, shape, , id = '', label = ''] = match;
    add(id, label, match.index, shape);
  }
  const duplicates = new Set<string>();
  for (const ids of groups.values()) {
    if (ids.size > 1) for (const id of ids) duplicates.add(id);
  }
  const numbers = new Map<string, FileNumber>();
  for (const [id] of [...first].sort((a, b) => a[1] - b[1])) {
    if (!duplicates.has(id)) continue;
    const number = numbers.size + 1;
    numbers.set(id, {
      attribute: ` data-file-number="${number}"`,
      prefix: `${t('attachmentNumber', { number })} · `,
    });
  }
  return numbers;
}

/** 本文中の例文を拾わないよう、プレビューの案内は fillFileCards がリンクの先頭に付けた属性で判定する */
export function hasNumberedFiles(html: string): boolean {
  return /<a data-file-number="\d+" /.test(html);
}

/**
 * 投稿された HTML を表示する枠の属性。API の応答も CSP の sandbox で同じ制限を掛ける（apps/api の html-frame.ts）。
 * allow-same-origin は付けない。付けると、HTML のスクリプトが読む人の Cookie で API を呼べてしまう
 */
export const HTML_FRAME = {
  sandbox: 'allow-scripts allow-popups allow-popups-to-escape-sandbox',
  src: (id: string) => `/html/${id}`,
} as const;

/** 本文の中に表示したものの下の行。名前・種類や大きさ（facts）と、ダウンロードへのリンク。viewer なら、大きく見るビューア（/attachments/{ID}）へのリンクも */
function embedMeta(
  { id, filename, url }: AttachmentDetail,
  facts: string,
  t: Words<'BodyCards'>,
  locale: Locale,
  { viewer = true, label = '' } = {},
  source?: string,
): string {
  const larger = `<a href="${attachmentPath(id, source)}" lang="${locale}">${escapeHtml(t('viewLarger'))}</a>`;
  return (
    `<p class="embed-meta">${label ? `<span class="embed-label">${label}</span>` : ''}<span class="embed-name">${escapeHtml(filename)}</span><span lang="${locale}">${escapeHtml(facts)}</span>` +
    `${viewer ? larger : ''}<a href="${escapeHtml(url)}" download lang="${locale}">${escapeHtml(t('download'))}</a></p>`
  );
}

/**
 * 本文の中に表示したものの、どの種類にも共通の始まりの属性。引用・貼り付け・印刷・位置の対応は .file-embed で見る。
 * data-src は画像の書き方（![名前](/files/…)）で書いた行き先で、貼り付けたときに書き方を戻し、プレビューを原稿の画像と対応づけるために持つ
 */
export const embedAttributes = (kind: string, src: string | null): string =>
  `class="file-embed ${kind}"${src === null ? '' : ` data-src="${src}"`}`;

/** 本文の中に表示する HTML。src は、画像の書き方で書いたときの行き先 */
function htmlEmbed(
  file: AttachmentDetail,
  src: string | null,
  labelHtml: string,
  t: Words<'BodyCards'>,
  locale: Locale,
): string {
  const { name, label } = embedName(file, labelHtml);
  return (
    `<div ${embedAttributes('html-embed', src)}><iframe class="html-embed-frame" src="${HTML_FRAME.src(file.id)}" sandbox="${HTML_FRAME.sandbox}" title="${name}" loading="lazy"></iframe>` +
    `${embedMeta(file, `HTML · ${formatBytes(file.size)}`, t, locale, { label })}</div>`
  );
}

/** ビューアで見せるページ。読み終えた PDF か、PDF に変換し終えた Word・PowerPoint のもの。まだか、見せられない種類なら null */
export function viewerPages({ url, content, preview }: AttachmentDetail) {
  if (content?.status === 'read' && content.pdf !== null) return { ...content.pdf, pdfUrl: url };
  return preview?.status === 'ready' ? preview : null;
}

type ViewerPages = NonNullable<ReturnType<typeof viewerPages>>;

/** ビューアで見せるファイルの、種類・ページ数・大きさ。PDF には、文字が検索に出ないわけも添える */
const pagesFacts = (file: AttachmentDetail, { pageCount }: ViewerPages, t: Words<'BodyCards'>) =>
  [
    kindLabel(file.contentType, t),
    t('pages', { pageCount }),
    formatBytes(file.size),
    ...(file.contentType === 'application/pdf' &&
    file.content?.status === 'read' &&
    !file.content.hasText
      ? [t('pdf.noText')]
      : []),
  ].join(' · ');

function embedName(file: AttachmentDetail, labelHtml: string) {
  const { alias } = cardName(file, labelHtml);
  const filename = escapeHtml(file.filename);
  return {
    label: alias,
    name: alias ? `${escapedAttribute(alias)} · ${filename}` : filename,
  };
}

/**
 * 本文の中でめくる資料の枠。初めは 1 ページ目の表紙の画像を、その縦横で空けた場所に出しておき、
 * めくる操作（.slides-controls）とページの絵は、ブラウザーの部品（app/slides.tsx）が data-pdf・data-pages を読んで足す
 */
function slides(
  file: AttachmentDetail,
  pages: ViewerPages,
  href: string,
  labelHtml: string,
  t: Words<'BodyCards'>,
  locale: Locale,
  source?: string,
): string {
  const { coverWidth: width, coverHeight: height } = pages;
  const { name, label } = embedName(file, labelHtml);
  return (
    `<div ${embedAttributes('slides', href)} role="group" aria-label="${name}" data-pdf="${escapeHtml(pages.pdfUrl)}" data-pages="${pages.pageCount}">` +
    `<div class="slides-stage" style="aspect-ratio:${width}/${height}" tabindex="-1">` +
    `<img class="slides-cover" src="${escapeHtml(pages.coverUrl)}" alt="" width="${width}" height="${height}" loading="lazy"></div>` +
    `<div class="slides-controls"></div>${embedMeta(file, pagesFacts(file, pages, t), t, locale, { label }, source)}` +
    (pages.pageCount > 1
      ? `<p class="embed-meta print:hidden" lang="${locale}">${escapeHtml(t('slides.print'))}</p>`
      : '') +
    '</div>'
  );
}

/**
 * 本文の中で再生する動画。自動では再生しない。読み込む前から、動画の縦横（読めなければ 16:9）で場所を空ける。
 * 幅は元の大きさまでにし、縦長でも画面の高さに収まるようにする。
 * ブラウザーが再生できなければ、部品（app/video.tsx）が template の中のダウンロードのカードに替える
 */
function video(
  file: AttachmentDetail,
  href: string,
  labelHtml: string,
  t: Words<'BodyCards'>,
  locale: Locale,
): string {
  const { width, height } = file.dimensions ?? { width: 1280, height: 720 };
  const { name, label } = embedName(file, labelHtml);
  return (
    `<div ${embedAttributes('video-embed', href)}>` +
    `<video src="${escapeHtml(file.url)}" aria-label="${name}" controls playsinline preload="metadata" ` +
    `style="aspect-ratio:${width}/${height};width:min(100%,${width}px,80svh*${width}/${height})"></video>` +
    embedMeta(file, `${kindLabel(file.contentType, t)} · ${formatBytes(file.size)}`, t, locale, {
      viewer: false,
      label,
    }) +
    `<template>${fileCard(file, null, href, t, locale, labelHtml)}</template></div>`
  );
}

/**
 * ファイルのカード。読み終えた PDF と、変換し終えた Word・PowerPoint は表紙とページ数を出してビューア（/attachments/{ID}）へ、
 * そのほかは種類と大きさを出してダウンロードへ向ける。PDF には、文字が検索（探すところの「添付ファイルも含む」）に出ないわけも添える
 * （OCR はしないので、文字のない（画像だけの）PDF も出ない）。Office とテキストの中身も検索に出るが、カードには書かない
 */
function fileCard(
  file: AttachmentDetail,
  pages: ViewerPages | null,
  href: string,
  t: Words<'BodyCards'>,
  locale: Locale,
  labelHtml = '',
  number?: FileNumber,
  source?: string,
): string {
  const { alias } = cardName(file, labelHtml);
  const label = alias ? `<span class="file-card-label">${alias}</span>` : '';
  const text = (facts: string) =>
    `<span class="file-card-text"><span class="file-card-name">${escapeHtml(file.filename)}</span>${label}` +
    `<span class="file-card-meta" lang="${locale}">${escapeHtml((number?.prefix ?? '') + facts)}</span></span></a></p>`;
  const start = `<p class="file-card-slot"><a${number?.attribute ?? ''} class="file-card"`;
  if (pages !== null) {
    return (
      `${start} href="${attachmentPath(file.id, source)}">` +
      `<img class="file-card-cover" src="${escapeHtml(pages.coverUrl)}" alt="" ` +
      `width="${pages.coverWidth}" height="${pages.coverHeight}" loading="lazy">` +
      text(`${pagesFacts(file, pages, t)} · ${t('view')}`)
    );
  }
  const facts = [
    kindLabel(file.contentType, t),
    formatBytes(file.size),
    // 文字を読んでいるところと読めなかったことを知らせるのは PDF だけ（ほかの種類は、読めてもカードの見た目が変わらない）
    ...(file.contentType === 'application/pdf' &&
    file.content !== null &&
    file.content.status !== 'read'
      ? [t(`pdf.${file.content.status}`)]
      : []),
    ...(file.preview === null || file.preview.status === 'ready'
      ? []
      : [t(`preview.${file.preview.status}`)]),
    t('download'),
  ].join(' · ');
  return `${start} href="${escapeHtml(href)}" download>${text(facts)}`;
}

/**
 * 読めたファイルの印を埋める。HTML はどちらの印でもその場に表示し（htmlEmbed）、埋め込みの印は、ビューアで見せられるファイルなら
 * めくる枠（slides）に、動画ならその場で再生する枠（video）にし、画像の名前でない画像（ほかの人のファイルは、公開時の変換が名前だけで決める）は画像にする。ほかはカードにする。
 * 名前と表示サイズが重なる別の添付には番号を添える。読めなかったファイルの印はリンクのまま残す
 */
export function fillFileCards(
  html: string,
  files: ReadonlyMap<string, AttachmentDetail>,
  t: Words<'BodyCards'>,
  locale: Locale,
  source?: string,
): string {
  const numbers = fileNumbersInDocumentOrder(html, files, t);
  const linked = html.replace(INLINE, (link, href: string, id: string, label: string) => {
    const file = files.get(id);
    if (file === undefined) return link;
    const view = viewerPages(file) !== null || file.contentType === 'text/html';
    const target = view
      ? `href="${attachmentPath(id, file.contentType === 'text/html' ? undefined : source)}"`
      : `href="${href}" download`;
    const number = numbers.get(id);
    const meta = t('inlineFile', {
      size: (number?.prefix ?? '') + formatBytes(file.size),
      action: t(view ? 'view' : 'download'),
    });
    return `<a${number?.attribute ?? ''} ${target} data-file-href="${href}">${label}<span class="file-link-meta" lang="${locale}">${escapeHtml(meta)}</span></a>`;
  });
  return linked.replace(SLOT, (slot, shape: string, href: string, id: string, text: string) => {
    const file = files.get(id);
    if (file === undefined) return slot;
    if (file.contentType === 'text/html') {
      return htmlEmbed(file, shape === 'embed' ? href : null, text, t, locale);
    }
    const pages = viewerPages(file);
    if (shape === 'embed') {
      if (pages !== null) return slides(file, pages, href, text, t, locale, source);
      if (file.contentType.startsWith('video/')) return video(file, href, text, t, locale);
      if (file.contentType.startsWith('image/')) {
        return `<p><img src="${href}" alt="${escapedAttribute(text)}"></p>`;
      }
    }
    return fileCard(file, pages, href, t, locale, text, numbers.get(id), source);
  });
}

/** 1 つの本文でカード・埋め込み・行内リンクのために取得するファイル数の上限。ノートのカード（NOTE_CARD_MAX）と同じく、1 回の表示で送る要求を抑える */
export const FILE_CARD_MAX = 30;

/**
 * 本文の添付ファイルを、カードと埋め込みを優先して FILE_CARD_MAX 件まで find で取り（読めなければ null）、印を埋めた本文を返す。
 * 取れなかった印はリンクのまま残し、ファイル 1 つのために画面を落とさない。読む画面とプレビューで使う
 */
export async function withFileCards(
  html: string,
  find: (id: string) => Promise<AttachmentDetail | null>,
  t: Words<'BodyCards'>,
  locale: Locale,
  source?: string,
): Promise<string> {
  const ids = fileCardIds(html).slice(0, FILE_CARD_MAX);
  if (ids.length === 0) return html;
  const found = await Promise.all(
    ids.map(async (id) => [id, await find(id).catch(() => null)] as const),
  );
  return fillFileCards(
    html,
    new Map(found.filter((entry): entry is [string, AttachmentDetail] => entry[1] !== null)),
    t,
    locale,
    source,
  );
}
