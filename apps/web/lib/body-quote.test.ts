// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { findQuote, passageIn, readBodyText, SHOWN_MS, showQuote } from './body-quote';
import { fillExternalVideos } from './external-video';
import { fillLinkCards } from './link-cards';

/** 本文の要素。html は API が変換した HTML に、読む画面の部品を足したもの */
function bodyOf(html: string): HTMLElement {
  const body = document.createElement('div');
  body.className = 'note-body';
  body.innerHTML = html;
  document.body.append(body);
  return body;
}

/** root の中の、text を含む最初の文字のノード */
function textNode(root: Element, text: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text && node.data.includes(text)) return node;
  }
  throw new Error(`「${text}」がない`);
}

/** from の文字の始めから、to の文字の終わりまで選ぶ */
function select(root: Element, from: string, to = from): Range {
  const range = document.createRange();
  const [start, end] = [textNode(root, from), textNode(root, to)];
  range.setStart(start, start.data.indexOf(from));
  range.setEnd(end, end.data.indexOf(to) + to.length);
  return range;
}

const math =
  '<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>E</mi></mrow><annotation encoding="application/x-tex">E=mc^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span>E</span><span>=</span><span>mc2</span></span></span>';

afterEach(() => document.body.replaceChildren());

describe('本文の文字の取り出し（readBodyText）', () => {
  it('段落・リスト・表・折りたたみの境で行を改め、行の中の書式は続けて読む', () => {
    const body = bodyOf(
      '<h2 id="a"><a class="heading-anchor" href="#a"></a>見出し</h2>\n<p><strong>太字</strong>と<code>code</code><br>\n次の行</p>\n<ul>\n<li>項目 1\n<ul>\n<li>子</li>\n</ul>\n</li>\n</ul>\n<table><thead><tr><th>列 A</th>\n<th>列 B</th></tr></thead></table><details><summary>詳しく</summary><div class="details-content"><p>中身</p><p>続き</p></div></details>',
    );
    expect(readBodyText(body).text).toBe(
      [
        '見出し',
        '太字とcode',
        '次の行',
        '項目 1',
        '子',
        '列 A',
        '列 B',
        '詳しく',
        '中身',
        '続き',
      ].join('\n'),
    );
  });

  it('コードの空白と空の行はそのまま、数式は TeX の原文、図は読まない', () => {
    const body = bodyOf(
      `<div class="code-filename">a.ts</div><pre><code><span>const a = 1;</span>\n\n  <span>b()</span>;\n</code></pre>\n<p>式は ${math} です</p>\n<div class="mermaid"><svg><text>図の中</text></svg></div>\n<p>終わり</p>`,
    );
    expect(readBodyText(body).text).toBe('a.ts\nconst a = 1;\n\n  b();\n式は E=mc^2 です\n終わり');
  });

  it('めくる資料の名前・ページの数・操作と、読めなかった埋め込みのリンクは読まない', () => {
    const body = bodyOf(
      '<p>前</p>\n<div class="file-embed slides"><div class="slides-controls"><span>3 / 12 ページ</span></div><p class="embed-meta"><span class="embed-name">資料.pdf</span></p></div>\n<p class="file-embed-slot"><a href="/files/x/a.pdf">a.pdf</a></p>\n<p>後</p>',
    );
    expect(readBodyText(body).text).toBe('前\n後');
  });

  it.each(['https://www.youtube.com/watch?v=aaaaaaaaaaa', '手順の動画'])(
    '動画「%s」は、画面が再生の枠を作る前も後も読まない',
    (name) => {
      const source = `<p>前</p>\n<p class="external-video-slot"><a href="https://www.youtube.com/watch?v=aaaaaaaaaaa">${name}</a></p>\n<p>後</p>`;
      const filled = fillExternalVideos(source, wordsIn('BodyCards'), 'ja');
      expect(filled).not.toBe(source);
      for (const html of [source, filled]) {
        expect(readBodyText(bodyOf(html)).text).toBe('前\n後');
      }
    },
  );

  it('外のサイトのリンクは、カードで見せても URL のままでも、同じ URL の文字になり、同じ引用が見つかる', () => {
    const url = 'https://example.com/a?b=1&c=2';
    const href = url.replace('&', '&#x26;');
    const source = `<p>前の文。</p>\n<p class="link-card-slot"><a href="${href}">${href}</a></p>\n<p>後の文。</p>`;
    const filled = fillLinkCards(source, [{ url, title: '題', description: '説明', image: null }]);
    expect(filled).not.toBe(source);
    const [plain, card] = [bodyOf(source), bodyOf(filled)];
    for (const body of [plain, card]) {
      expect(readBodyText(body).text).toBe(`前の文。\n${url}\n後の文。`);
    }
    const link = document.createRange();
    link.selectNodeContents(plain.querySelector('a') as Element);
    const quote = passageIn(plain, link)?.quote;
    expect(quote?.exact).toBe(url);
    expect(findQuote(readBodyText(card).text, quote as NonNullable<typeof quote>)).not.toBeNull();
    // 前の段落を 3 回クリックで選ぶと、範囲はリンクの段落の先頭で終わる
    const before = document.createRange();
    before.setStart(textNode(card, '前の文'), 0);
    before.setEnd(card.querySelector('.link-card-slot') as Element, 0);
    expect(passageIn(card, before)?.quote.exact).toBe('前の文。');
  });

  it('画面が足した部品（ボタン・カード・脚注の番号と戻るリンク・読み上げだけの文字）は読まない', () => {
    const body = bodyOf(
      '<p>前<button class="link-preview">概要</button><a class="mention">@ken<span class="mention-name">（佐藤 健）</span></a>の文<sup><a href="#fn-1" data-footnote-ref>1</a></sup>。</p>\n<div class="note-card-slot"><a class="note-card">カードの題</a></div>\n<ul class="section-relations"><li>例外 控えを取る</li></ul><button class="section-connections">この節の関連</button>\n<section data-footnotes><h2 class="sr-only">脚注</h2>\n<ol>\n<li id="fn-1">\n<p>脚注の文 <a href="#fnref-1" data-footnote-backref>↩</a></p>\n</li>\n</ol>\n</section>',
    );
    expect(readBodyText(body).text).toBe('前@kenの文。\n脚注の文 ');
  });
});

describe('選んだ文（passageIn）', () => {
  it('選んだ文字と、前後の 32 文字までを取り出す。選んだ文字の前後の空白は、前後の文字に回す', () => {
    const before = 'あ'.repeat(40);
    const body = bodyOf(`<p>${before}次は <b>金曜</b>に出す 予定です</p>`);
    expect(passageIn(body, select(body, ' ', '出す '))?.quote).toEqual({
      strikes: [],
      exact: '金曜に出す',
      prefix: `${'あ'.repeat(29)}次は `,
      suffix: ' 予定です',
    });
  });

  it('段落をまたいで選ぶと、境を改行にする。次の段落の先頭で終わる選択（3 回のクリック）は、次の段落を含めない', () => {
    const body = bodyOf('<p>一つ目の文。</p>\n<p>二つ目の文。</p>\n<p>三つ目</p>');
    expect(passageIn(body, select(body, '目の文', '二つ目'))?.quote).toEqual({
      strikes: [],
      exact: '目の文。\n二つ目',
      prefix: '一つ',
      suffix: 'の文。\n三つ目',
    });
    const whole = document.createRange();
    whole.setStart(textNode(body, '一つ'), 0);
    whole.setEnd(body.querySelectorAll('p')[1] as Element, 0);
    expect(passageIn(body, whole)?.quote.exact).toBe('一つ目の文。');
  });

  it('数式の一部だけを選んでも、数式の全体にする', () => {
    const body = bodyOf(`<p>式は ${math} です</p>`);
    expect(passageIn(body, select(body, 'mc2', ' です'))?.quote).toEqual({
      strikes: [],
      exact: 'E=mc^2 です',
      prefix: '式は ',
      suffix: '',
    });
  });

  it('絵文字の途中で切れた前後の文字は、切れた分を落とす', () => {
    const body = bodyOf(`<p>${'🎉'.repeat(20)}あ選ぶあ${'🎉'.repeat(20)}</p>`);
    expect(passageIn(body, select(body, '選ぶ'))?.quote).toEqual({
      strikes: [],
      exact: '選ぶ',
      prefix: `${'🎉'.repeat(15)}あ`,
      suffix: `あ${'🎉'.repeat(15)}`,
    });
  });

  it('本文の外から始めても終えても、本文の中だけを取り出す。本文を丸ごと囲む選択（すべて選択）と、本文の外・部品だけの選択は null', () => {
    const outside = document.createElement('p');
    outside.textContent = '本文の外';
    const body = bodyOf(
      '<p>本文の文</p>\n<div class="mermaid"><svg><text>図の中</text></svg></div>\n<p> </p>',
    );
    document.body.prepend(outside);
    const range = document.createRange();
    range.setStart(textNode(outside, '本文の外'), 0);
    range.setEnd(textNode(body, '本文の文'), 3);
    expect(passageIn(body, range)?.quote.exact).toBe('本文の');
    range.selectNodeContents(document.body);
    expect(passageIn(body, range)).toBeNull();
    range.selectNodeContents(outside);
    expect(passageIn(body, range)).toBeNull();
    expect(passageIn(body, select(body, '図の中'))).toBeNull();
    range.selectNodeContents(body.querySelectorAll('p')[1] as Element);
    expect(passageIn(body, range)).toBeNull();
  });

  it('選んだ文の場所を、描いた文字の範囲で返す', () => {
    const body = bodyOf('<p>次は<b>金曜</b>に出す</p>');
    const passage = passageIn(body, select(body, '曜', 'に'));
    expect(passage?.ranges.map((r) => r.toString())).toEqual(['曜', 'に']);
  });
});

describe('本文の中の同じ文を探す（findQuote）', () => {
  const text = '版 1 は金曜に出す。版 2 は木曜に出す。版 3 は金曜に出す。';

  it('一致が 1 つなら、前後の文字が変わっていてもそこを返す', () => {
    expect(findQuote(text, { exact: '木曜に出す', prefix: '前とは違う', suffix: '！' })).toBe(
      text.indexOf('木曜'),
    );
  });

  it('いくつもあれば、前後の文字が長く一致する所を返す。同じなら移らない', () => {
    const last = text.lastIndexOf('金曜');
    const exact = '金曜に出す';
    expect(findQuote(text, { exact, prefix: '版 3 は', suffix: '。' })).toBe(last);
    // 前の文だけが直っていても、後の文字で見分ける
    expect(findQuote(text, { exact, prefix: '書き直した', suffix: '。版 2' })).toBe(
      text.indexOf(exact),
    );
    expect(findQuote(text, { exact, prefix: '', suffix: '' })).toBeNull();
  });

  it('前後32文字ずつも同じなら、選んだB工区の単価だけに戻る', () => {
    const exact = '上限単価は30万円';
    const part = `<p>${'前'.repeat(40)}<b>${exact}</b>${'後'.repeat(40)}</p>`;
    const body = bodyOf(`<h2>A工区</h2>${part}<h2>B工区</h2>${part}`);
    const range = document.createRange();
    range.selectNodeContents(body.querySelectorAll('b')[1] as Element);
    const quote = passageIn(body, range)?.quote;
    if (!quote) throw new Error('選択なし');
    const { text } = readBodyText(body);
    expect(findQuote(text, quote)).toBe(text.lastIndexOf(exact));
  });

  it('なければ null', () => {
    expect(findQuote(text, { exact: '土曜に出す', prefix: '版 3 は', suffix: '。' })).toBeNull();
  });
});

describe('本文の文へ移る（showQuote）', () => {
  const painted = new Map<string, Range[]>();
  let scrolls: number[];

  beforeEach(() => {
    vi.useFakeTimers();
    painted.clear();
    vi.stubGlobal(
      'Highlight',
      class {
        ranges: Range[];
        constructor(...ranges: Range[]) {
          this.ranges = ranges;
        }
      },
    );
    vi.stubGlobal('CSS', {
      highlights: {
        set: (name: string, highlight: { ranges: Range[] }) => painted.set(name, highlight.ranges),
        delete: (name: string) => painted.delete(name),
      },
    });
    scrolls = [];
    vi.stubGlobal('innerHeight', 900);
    vi.stubGlobal('scrollBy', (_: number, y: number) => scrolls.push(y));
    // jsdom は文字の位置を測れない
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 1500, 100, 20);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const quote = { exact: '二つ目の文', prefix: '', suffix: '' };
  const shown = () => [...painted.values()].flat().map((r) => r.toString());

  it('文を画面の上から 3 分の 1 へ送り、囲む段落にフォーカスを置き、少しの間だけ塗る。本文の HTML は塗るために変えない', () => {
    const body = bodyOf('<p>一つ目の文。</p>\n<p>二つ<b>目の文</b>。</p>');
    expect(showQuote(body, quote)).toBe(true);
    expect(scrolls).toEqual([1200]);
    const paragraph = body.querySelectorAll('p')[1];
    expect(document.activeElement).toBe(paragraph);
    expect(shown()).toEqual(['二つ', '目の文']);
    expect(paragraph?.innerHTML).toBe('二つ<b>目の文</b>。');

    // 続けて押したら、あとに押した文を塗り終えるまで塗る
    vi.advanceTimersByTime(SHOWN_MS - 1);
    showQuote(body, { ...quote, exact: '一つ目' });
    vi.advanceTimersByTime(SHOWN_MS - 1);
    expect(shown()).toEqual(['一つ目']);
    vi.advanceTimersByTime(1);
    expect(shown()).toEqual([]);
  });

  it('閉じた折りたたみの中の文は、開いてから見せる', () => {
    const body = bodyOf(
      '<details><summary>外</summary><details><summary>内</summary><p>二つ目の文</p></details></details><details><summary>別</summary><p>ほか</p></details>',
    );
    expect(showQuote(body, quote)).toBe(true);
    expect([...body.querySelectorAll('details')].map((d) => d.open)).toEqual([true, true, false]);
  });

  it('いまの本文になければ、何もせず false', () => {
    const body = bodyOf('<p>一つ目の文。</p>');
    expect(showQuote(body, quote)).toBe(false);
    expect(scrolls).toEqual([]);
    expect(shown()).toEqual([]);
  });

  it('文字を塗れないブラウザーでは、送るだけにする', () => {
    vi.stubGlobal('CSS', {});
    vi.stubGlobal('Highlight', undefined);
    const body = bodyOf('<p>二つ目の文</p>');
    expect(showQuote(body, quote)).toBe(true);
    expect(scrolls).toEqual([1200]);
  });
});
