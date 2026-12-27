import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import { headingLabels } from './toc';

/**
 * 公開時（コメントは書いたとき）の変換（packages/markdown）が書く、画面の文言を入れる場所。HTML は言語によらず 1 つだけ保存するので、
 * 文言は入れずに空にしておき、読むときに画面が入れる。変換が書く決まった形だけを場所と見なす。
 * 脚注の見出しと戻るリンクの名前だけは、変換の道具（remark-rehype）が入れる英語のままなので、入れ替える（前に公開した HTML にも効く）。
 * 最後の形は、場所でないタグの全体。タグを 1 つずつ端から端まで読み進めるので、属性の値の中から照合が始まることはない。
 * 保存した HTML は、文字の中の < と属性の値の中の " を逃がしてあるが、属性の値の中の < はそのままなので、これがないと
 * リンクの説明などに書いた文字を場所と取り違え、入れた文言で属性が閉じて、続きがタグとして動いてしまう
 */
const PLACES =
  /<button type="button" class="code-copy"><\/button>|<button type="button" class="diagram-copy" data-copy="(image|source)"><\/button>|<summary class="details-untitled"><\/summary>|(<a href="[^"]*" class="heading-anchor") aria-label="([^"]*)"|<p class="mermaid-error" role="note"(?: data-line="(\d+)")?><\/p>|<span class="external-image-note"><\/span>|(<span class="katex-error math-macro")|(<input type="checkbox"(?: checked)? disabled)>|(<h2 class="sr-only" id="[^"]*footnote-label")>Footnotes(<\/h2>)|(<a href="[^"]*" data-footnote-backref="") aria-label="Back to reference ([\d-]+)"|(<[^">]*(?:"[^"]*"[^">]*)*>)/g;

/** 本文の言語。文字の種類から決める（かなか漢字があれば日本語）。読み上げが画面の言語と違う本文も正しく読めるよう、lang に付ける */
export const bodyLang = (text: string): Locale =>
  /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(text) ? 'ja' : 'en';

/**
 * html の文言を入れる場所に、画面の言語の文言を入れる。本文の入れ物には本文の言語の lang（bodyLang）が付くので、
 * 文言には画面の言語の lang を付ける（本文に入れるほかの文言も同じ）。見出しのリンクの名前と、使えない数式のわけ（title）は、
 * 本文の文字（見出し・TeX の原文）と同じ要素に付くので本文の言語のままにする
 */
export function fillBodyWords(html: string, t: Words<'BodyWords'>, locale: Locale): string {
  const lang = ` lang="${locale}"`;
  // 目次や改訂後の候補と同じ番号を付けるため、リンクを持つ見出しを本文の順に数える。
  const names: string[] = [];
  if (html.includes('heading-anchor')) {
    for (const match of html.matchAll(PLACES)) if (match[3] !== undefined) names.push(match[3]);
  }
  const labels = headingLabels(names);
  let index = 0;
  return html.replace(
    PLACES,
    (
      place,
      copy?: string,
      link?: string,
      heading?: string,
      line?: string,
      macro?: string,
      task?: string,
      footnotes?: string,
      footnotesEnd?: string,
      back?: string,
      reference?: string,
      tag?: string,
    ) => {
      if (tag !== undefined) return tag;
      if (link !== undefined) {
        // 見出しの文字は、属性の値として逃がしてあるまま入れる
        return `${link} aria-label="${t('headingLink', { text: labels[index++] ?? heading ?? '' })}"`;
      }
      if (macro !== undefined) return `${macro} title="${t('mathMacro')}"`;
      if (task !== undefined) return `${task} aria-label="${t('task')}"${lang}>`;
      if (footnotes !== undefined) return `${footnotes}${lang}>${t('footnotes')}${footnotesEnd}`;
      if (back !== undefined) {
        return `${back} aria-label="${t('footnoteBack', { reference: reference ?? '' })}"${lang}`;
      }
      const [open, close] = place.split('><');
      const word = place.startsWith('<summary')
        ? t('details')
        : place.startsWith('<p')
          ? t('diagramFailed', { line: line ?? 'none' })
          : place.startsWith('<span')
            ? t('externalImage')
            : t(copy === undefined ? 'copy' : copy === 'image' ? 'copyImage' : 'copySource');
      return `${open}${lang}>${word}<${close}`;
    },
  );
}
