import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { NoteConnections } from './api';
import { ownEvidence } from './connection-display';
import { escapeHtml } from './file-cards';
import { settlesWithin } from './settles-within';

/**
 * 読む画面の「この節の関連」のボタン。ノート全体のつながりを本文と並べて取り、
 * このノートから書いたリンクか候補の根拠がある節の見出しのすぐ後ろに書く。押すとその節のつながりを取り直して出す（connections.tsx）。
 * ノート全体の結果は、件数の上限で欠け、同じコードや同じリンク先は最初の節だけに出るので、節の件数とは合わない。
 * 食い違う数を見せないよう、ボタンには件数を書かない
 */

/** 本文が、つながりを待つ時間の上限（ミリ秒）。本文がそろってから数え、間に合わなければボタンなしで本文を出す */
const CONNECTIONS_WAIT_MS = 300;

/**
 * 取れたつながり。取れないか、本文（body）がそろってから CONNECTIONS_WAIT_MS のうちに届かなければ null（つながりのために本文を落とさず、待たせない）。
 * 本文の失敗は、本文を待つ側が受け取る
 */
export async function connectionsInTime(
  work: Promise<NoteConnections>,
  body: Promise<unknown>,
): Promise<NoteConnections | null> {
  const connections = work.catch(() => null);
  await body.catch(() => {});
  return (await settlesWithin(connections, CONNECTIONS_WAIT_MS)) ? connections : null;
}

/**
 * 根拠のある節のアンカー。null は、最初の見出しより前か、節の分からないリンク。このノートへのリンクは本文の下の欄に出すので数えない。
 * 種類のある関係は、付けたノートでも付けられたノートでも節が決まっているので、どちら向きも数える
 */
function connectedSections({
  typedRelations,
  relations,
  suggestions,
}: NoteConnections): Set<string | null> {
  const evidence = [
    ...typedRelations.map((r) => ownEvidence(r).own),
    ...relations.filter((r) => r.direction === 'outgoing').map((r) => r.evidence),
    ...suggestions.flatMap((s) => s.reasons.map((reason) => reason.evidence)),
  ];
  return new Set(evidence.map((e) => e?.heading?.anchor ?? null));
}

/**
 * 見出しの開始タグ。属性の値の " は公開時の変換が逃がし、アンカーは空白・>・/ で始まらないので、
 * 求めたアンカーに一致するものは本物の見出しだけ（属性の値の中に偽物を書けない）
 */
const HEADING_OPEN = /<(h[1-6]) id="([^"]*)">/g;

/** タグ 1 つ。属性の値には > も </h2> もそのまま入るので、値ごと読み飛ばしてタグの終わりを決める */
const TAG = /<[^">]*(?:"[^"]*"[^">]*)*>/g;

/** from（開始タグのすぐ後ろ）から始まる name の要素の、閉じタグのすぐ後ろの位置。見出しの中に見出しは入らない */
function elementEnd(html: string, from: number, name: string): number {
  TAG.lastIndex = from;
  for (let tag = TAG.exec(html); tag !== null; tag = TAG.exec(html)) {
    if (tag[0] === `</${name}>`) return TAG.lastIndex;
  }
  return html.length;
}

/** ボタン。attributes は逃がした後の属性 */
const button = (attributes: string, label: string, locale: Locale): string =>
  `<button type="button" class="connections-button" lang="${locale}"${attributes} ` +
  `aria-haspopup="dialog" aria-expanded="false">${label}</button>`;

/**
 * 根拠のある節の見出しのすぐ後ろに「この節の関連」を、見出しに属さない根拠があれば本文の終わりに「このノートの関連」を足す。
 * HTML に書くので本文と一緒に出て、後から行が動かない。見出しの外に置き、見出しの読み上げの名前に混ぜない
 */
export function addConnectionButtons(
  html: string,
  connections: NoteConnections | null,
  t: Words<'ConnectionButtons'>,
  locale: Locale,
): string {
  if (connections === null) return html;
  const sections = connectedSections(connections);
  const anchors = new Set([...sections].filter((a) => a !== null).map(escapeHtml));
  let out = '';
  let done = 0;
  for (const open of html.matchAll(HEADING_OPEN)) {
    const [tag, name = '', anchor = ''] = open;
    if (!anchors.has(anchor)) continue;
    const end = elementEnd(html, open.index + tag.length, name);
    out += `${html.slice(done, end)}<div class="section-connections">${button(` data-anchor="${anchor}"`, escapeHtml(t('ofSection')), locale)}</div>`;
    done = end;
  }
  out += html.slice(done);
  return sections.has(null)
    ? `${out}<div class="note-connections">${button('', escapeHtml(t('ofNote')), locale)}</div>`
    : out;
}
