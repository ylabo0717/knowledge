import { describe, expect, it } from 'vitest';
import { renderNote } from './index.js';

describe('数式（$…$・$$…$$）', () => {
  it('$…$ は文の中の数式、$$…$$ は独立した数式として KaTeX で描く', async () => {
    const { html } = await renderNote('円の面積は $\\pi r^2$ です。\n\n$$\n\\sum_{i=1}^{n} i\n$$');
    expect(html).toMatch(/<p>円の面積は <span class="katex">.*<\/span> です。<\/p>/s);
    expect(html).toContain('<span class="katex-display">');
    // 読み上げ用の MathML も付く
    expect(html).toContain('<annotation encoding="application/x-tex">\\pi r^2</annotation>');
  });

  it('書いた TeX を math の data-source に持つ（ブラウザーでコピーすると annotation は落ちる）', async () => {
    const { html } = await renderNote('$a < "b"$\n\n```math\n\\frac{a}{b}\n```');
    expect(html).toContain(
      '<math xmlns="http://www.w3.org/1998/Math/MathML" data-source="a < &#x22;b&#x22;">',
    );
    expect(html).toMatch(/<math [^>]*display="block"[^>]* data-source="\\frac\{a\}\{b\}">/);
  });

  it('```math のコードブロックも独立した数式にする', async () => {
    const { html } = await renderNote('```math\na^2 + b^2 = c^2\n```');
    expect(html).toContain('<span class="katex-display">');
    expect(html).not.toContain('<pre');
  });

  it('リンクやクラスを足す命令（\\href・\\htmlClass）は使えず、命令の名前を危険の色の文字で出す', async () => {
    const { html } = await renderNote('$\\href{javascript:alert(1)}{x}$ と $\\htmlClass{evil}{y}$');
    expect(html).not.toMatch(/href="javascript:|class="evil"/);
    expect(html).toContain('<span class="mord" style="color:var(--color-danger);">\\href</span>');
  });

  it('書き間違えた数式は、ほかの部分を壊さずに誤りとして出す', async () => {
    const { html } = await renderNote('前 $\\frac{1}{$ 後');
    expect(html).toContain('katex-error');
    expect(html).toContain('後');
  });

  it('コードの中の $ は数式にしない', async () => {
    const { html } = await renderNote('`$x$` と\n\n```sh\necho $HOME$\n```');
    expect(html).not.toContain('katex');
  });

  it('お金やシェルの変数の $ は数式にしない（開きの直後と閉じの直前に空白があるか、閉じの直後が数字なら数式でない）', async () => {
    for (const text of [
      '価格は $5 と $10 です',
      '$HOME と $PATH',
      '$5 から$10 まで',
      'a $ b $ c',
    ]) {
      const { html } = await renderNote(text);
      expect(html, text).not.toContain('katex');
      expect(html, text).toContain(`<p>${text}</p>`);
    }
  });

  it('数式でない $ の間にあるリンクも拾う', async () => {
    const result = await renderNote('価格は $5 と [[計画]] で $10 です');
    expect(result.html).not.toContain('katex');
    expect(result.links).toEqual([{ kind: 'title', title: '計画' }]);
  });

  it('数式でない $ と同じ段落にある数式も、そこだけを数式にする', async () => {
    const result = await renderNote('価格は $5 と [[予算]] で $10 です。円の面積は $\\pi r^2$。');
    expect(result.html.match(/<span class="katex">/g)).toHaveLength(1);
    expect(result.html).toContain('<annotation encoding="application/x-tex">\\pi r^2</annotation>');
    expect(result.html).toMatch(
      /^<p>価格は \$5 と <a [^>]*>予算<\/a> で \$10 です。円の面積は <span class="katex">/,
    );
    expect(result.links).toEqual([{ kind: 'title', title: '予算' }]);
  });

  it('閉じの $ の直後に $ が続くものは数式にしない', async () => {
    for (const text of ['$a$$', '$x$$y$']) {
      const { html } = await renderNote(text);
      expect(html, text).toBe(`<p>${text}</p>`);
    }
  });

  it('数式の中の \\$ は閉じにしない', async () => {
    const { html } = await renderNote('$\\$5 + x$');
    expect(html).toContain('<annotation encoding="application/x-tex">\\$5 + x</annotation>');
  });

  it('文の中の $$…$$ と、句読点の前の $…$ は数式にする', async () => {
    const { html } = await renderNote('$a$、$$b$$ と $c + d$。');
    expect(html.match(/<span class="katex">/g)).toHaveLength(3);
  });

  it('大きさに上限があり、大きな四角は 20em に抑える', async () => {
    const { html } = await renderNote('$\\rule{100em}{100em}$');
    expect(html).toContain('border-right-width:20em');
    expect(html).not.toContain('100em;');
  });

  it('マクロを定義する命令（\\def・\\newcommand など）は使えず、数式を描かずに誤りとして出す', async () => {
    // 定義したマクロを繰り返すと、展開の回数の上限の内でも出力が入力の数千倍に膨らむ
    const bomb = `$\\def\\a{${'\\colorbox{red}{x}'.repeat(15)}}${'\\a'.repeat(100)}$`;
    for (const text of [
      bomb,
      '$\\newcommand{\\b}{x}\\b$',
      '$\\gdef\\c{x}\\c$',
      '$$\n\\let\\d=x\\d\n$$',
      // ```math は remark-math を通らず、ふつうのコードブロックとして届く
      `\`\`\`math\n${bomb.slice(1, -1)}\n\`\`\``,
    ]) {
      const { html } = await renderNote(text);
      expect(html, text).not.toContain('class="katex"');
      expect(html, text).toContain('katex-error');
      expect(html.length, text).toBeLessThan(text.length * 2 + 300);
    }
    // 名前の頭が同じ命令（\\left など）は使える
    expect((await renderNote('$\\left( x \\right)$')).html).toContain('class="katex"');
  });
});
