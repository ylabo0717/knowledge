import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { NoteConnections } from './api';
import { notePath, ownEvidence } from './connection-display';
import { escapeHtml } from './file-cards';
import type { NoteWords } from './note-display';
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

/** 1 つの節の見出しの下に並べる関係の数。残りは「この節の関連」にすべて出る */
const LINES_MAX = 3;

/**
 * 節を読むときに知らないと困る関係の、見出しの下の 1 行。節のアンカー（最初の見出しより前なら null）ごとにまとめる。
 * この節の例外、この節の前提、この節の問題への対策だけを出し、読み進めても困らないもの（補足と、この節がほかのノートの例外・前提・対策に
 * なること）は「この節の関連」に任せる
 */
function relationLines(
  { typedRelations }: NoteConnections,
  t: Words<'ConnectionButtons'>,
  words: NoteWords,
): Map<string | null, string[]> {
  const lines = new Map<string | null, string[]>();
  for (const relation of typedRelations) {
    const { kind, direction, condition, note } = relation;
    if (kind === 'supplements' || direction !== (kind === 'depends_on' ? 'outgoing' : 'incoming')) {
      continue;
    }
    const { own, other } = ownEvidence(relation);
    const anchor = own.heading?.anchor ?? null;
    const before = lines.get(anchor) ?? [];
    if (before.length === LINES_MAX) continue;
    const parts = [
      `<span class="relation-kind">${escapeHtml(t(`line.${kind}`))}</span>`,
      condition === null ? '' : escapeHtml(t('line.when', { condition })),
      `<a href="${escapeHtml(notePath(note, other))}">${escapeHtml(words.displayTitle(note.title))}</a>`,
      note.status === 'outdated'
        ? `<span class="relation-outdated">${escapeHtml(words.t('outdated'))}</span>`
        : '',
      `<span class="relation-author">${escapeHtml(words.authorName(note.author))}</span>`,
    ];
    lines.set(anchor, [
      ...before,
      `<li data-relation="${escapeHtml(relation.id)}">${parts.filter((part) => part !== '').join(' ')}</li>`,
    ]);
  }
  return lines;
}

/** 関係の 1 行を並べたもの。本文の言語ではなく、画面の言語で読み上げる */
const relationList = (lines: readonly string[] | undefined, locale: Locale): string =>
  lines ? `<ul class="section-relations" lang="${locale}">${lines.join('')}</ul>` : '';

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
 * 根拠のある節の見出しのすぐ後ろに、この節の例外・前提・対策の行と「この節の関連」を、見出しに属さない根拠があれば本文の終わりに「このノートの関連」を足す。
 * 最初の見出しより前に付いた例外・前提・対策は、本文のはじめに出す。
 * HTML に書くので本文と一緒に出て、後から行が動かない。見出しの外に置き、見出しの読み上げの名前に混ぜない
 */
export function addSectionConnections(
  html: string,
  connections: NoteConnections | null,
  t: Words<'ConnectionButtons'>,
  words: NoteWords,
): string {
  if (connections === null) return html;
  const { locale } = words;
  const lines = relationLines(connections, t, words);
  const byAnchor = new Map(
    [...lines].map(([a, found]) => [a === null ? null : escapeHtml(a), found]),
  );
  const sections = connectedSections(connections);
  const anchors = new Set([...sections].filter((a) => a !== null).map(escapeHtml));
  let out = relationList(byAnchor.get(null), locale);
  let done = 0;
  for (const open of html.matchAll(HEADING_OPEN)) {
    const [tag, name = '', anchor = ''] = open;
    if (!anchors.has(anchor)) continue;
    const end = elementEnd(html, open.index + tag.length, name);
    out += `${html.slice(done, end)}${relationList(byAnchor.get(anchor), locale)}<div class="section-connections">${button(` data-anchor="${anchor}"`, escapeHtml(t('ofSection')), locale)}</div>`;
    done = end;
  }
  out += html.slice(done);
  return sections.has(null)
    ? `${out}<div class="note-connections">${button('', escapeHtml(t('ofNote')), locale)}</div>`
    : out;
}
