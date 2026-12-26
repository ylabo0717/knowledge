import { renderNote } from '@knowledge/markdown';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { bodyLang, fillBodyWords } from './body-words';

const fill = (html: string, locale: 'ja' | 'en') =>
  fillBodyWords(html, wordsIn('BodyWords', locale), locale);

// packages/markdown が書く、文言を入れる場所
const code = '<button type="button" class="code-copy"></button>';
const image = '<button type="button" class="diagram-copy" data-copy="image"></button>';
const source = '<button type="button" class="diagram-copy" data-copy="source"></button>';
const heading = (text: string) => `<a href="#a" class="heading-anchor" aria-label="${text}">`;
const failed = (line: string) => `<p class="mermaid-error" role="note"${line}></p>`;

describe('本文のボタンなどの名前（fillBodyWords）', () => {
  it('コードと図のボタンに、画面の言語の名前を入れる', () => {
    expect(fill(`${code}${image}${source}`, 'en')).toBe(
      '<button type="button" class="code-copy" lang="en">Copy</button>' +
        '<button type="button" class="diagram-copy" data-copy="image" lang="en">Copy image</button>' +
        '<button type="button" class="diagram-copy" data-copy="source" lang="en">Copy source</button>',
    );
  });

  it('見出しのリンクの名前は、見出しの文字を入れた文にする。記号は逃がしたまま入れる', () => {
    expect(fill(heading('A &#x22;b&#x22; &#x26; {c}'), 'en')).toBe(
      heading('Link to “A &#x22;b&#x22; &#x26; {c}”'),
    );
    expect(fill(heading('概要'), 'ja')).toBe(heading('「概要」へのリンク'));
  });

  it('タスクのチェックボックスに、画面の言語の名前を付ける', () => {
    expect(
      fill('<input type="checkbox" checked disabled> <input type="checkbox" disabled>', 'en'),
    ).toBe(
      '<input type="checkbox" checked disabled aria-label="Task" lang="en"> <input type="checkbox" disabled aria-label="Task" lang="en">',
    );
  });

  it('タイトルのない :::details、描けない図、使えない数式のわけを入れる', () => {
    expect(fill('<summary class="details-untitled"></summary>', 'en')).toBe(
      '<summary class="details-untitled" lang="en">Details</summary>',
    );
    expect(fill(failed(' data-line="2"'), 'en')).toContain(">Couldn't show the diagram (line 2)<");
    expect(fill(failed(''), 'en')).toContain(">Couldn't show the diagram<");
    expect(fill('<span class="katex-error math-macro" style="">', 'en')).toBe(
      '<span class="katex-error math-macro" title="Commands that define macros (such as \\def and \\newcommand) aren\'t supported" style="">',
    );
  });

  it('外部の画像のリンクに、画像を出していないわけを添える', () => {
    expect(fill('<span class="external-image-note"></span>', 'ja')).toBe(
      '<span class="external-image-note" lang="ja">（外部の画像は表示されません）</span>',
    );
    expect(fill('<span class="external-image-note"></span>', 'en')).toBe(
      '<span class="external-image-note" lang="en"> (external images aren\'t shown)</span>',
    );
  });

  it('脚注の見出しと、本文へ戻るリンクの名前を、画面の言語にする（コメントの中の脚注も）', async () => {
    const body = '本文[^1] と[^1]\n\n[^1]: 注';
    for (const idPrefix of ['', 'comment-1-']) {
      const { html } = await renderNote(body, { idPrefix });
      const ja = fill(html, 'ja');
      expect(ja).toContain(
        `<h2 class="sr-only" id="${idPrefix}footnote-label" lang="ja">脚注</h2>`,
      );
      expect(ja).toContain(' aria-label="本文の脚注 1 に戻る" lang="ja" ');
      expect(ja).toContain(' aria-label="本文の脚注 1-2 に戻る" lang="ja" ');
      expect(ja).not.toMatch(/Footnotes|Back to reference/);
      expect(fill(html, 'en')).toContain(' aria-label="Back to footnote 1 in the text" lang="en" ');
    }
  });

  it('本文に書いた「Footnotes」の見出しは、書いたまま', async () => {
    const { html } = await renderNote('## Footnotes\n\nBack to reference 1');
    const ja = fill(html, 'ja');
    expect(ja).toContain('<h2 id="footnotes">Footnotes<');
    expect(ja).toContain('Back to reference 1');
  });

  it('本文に書いた文字を、文言を入れる場所と取り違えない', () => {
    const written =
      '<p>&#x3C;summary>&#x3C;/summary> class="heading-anchor" aria-label="a"</p><summary>題</summary>';
    expect(fill(written, 'en')).toBe(written);
  });

  it('属性の値の中のタグに見える文字には、何も入れない（入れた " で属性が閉じると、続きがタグとして動く）', () => {
    const written = '<a title="<summary></summary><img src=x onerror=alert(1)>">x</a>';
    expect(fill(written, 'ja')).toBe(written);
  });

  it('属性の値から始まり、後ろの文字やタグにまたがる並びを、見出しのリンクと取り違えない', () => {
    const written =
      '<a href="/y" title="<a href=">x</a>k" class="heading-anchor" aria-label="<img alt="a onerror=alert(1) src=z b">';
    expect(fill(written, 'en')).toBe(written);
  });
});

it('本文の言語は、かなか漢字があれば日本語、なければ英語とする', () => {
  expect(bodyLang('<p>了解</p>')).toBe('ja');
  expect(bodyLang('<p>テスト</p>')).toBe('ja');
  expect(bodyLang('<p>Deploy steps</p>')).toBe('en');
});
