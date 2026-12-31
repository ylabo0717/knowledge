import { PIECE_BYTES } from '@knowledge/core';
// @ts-expect-error 型（@types/jsdom）は DOM の型を API 全体に足してしまうので入れない
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { htmlFrameResponse } from './html-frame.js';

/** 保存した HTML を、ストレージから読むのと同じ大きさに分けて渡す */
const frameOf = (html: Uint8Array, staticOnly?: boolean) =>
  htmlFrameResponse(
    {
      size: html.length,
      pieces: async function* () {
        for (let at = 0; at < html.length; at += PIECE_BYTES)
          yield html.subarray(at, at + PIECE_BYTES);
      },
    },
    staticOnly,
  );

describe('投稿された HTML の中のリンク', () => {
  /** 応答の HTML を開いて #link を押したあとの、リンクの target と rel */
  const click = async (html: string) => {
    const response = await frameOf(new TextEncoder().encode(html));
    const { window } = new JSDOM(await response.text(), {
      url: 'https://knowledge.example/html/1',
      runScripts: 'dangerously',
      beforeParse: (opened: { URL: { canParse?: unknown } }) => {
        // Safari 16 にはない。この関数に頼ると、リンクを押しても何も起きない
        delete opened.URL.canParse;
      },
    });
    // jsdom は別のページへ移れないので、移る動きだけを止める
    window.addEventListener('click', (event: { preventDefault(): void }) => event.preventDefault());
    const link = window.document.querySelector('#link');
    link.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    const anchor = link.closest('a');
    return { target: anchor.getAttribute('target'), rel: anchor.getAttribute('rel') };
  };
  const newTab = { target: '_blank', rel: 'noopener noreferrer' };
  const untouched = { target: null, rel: null };

  it.each([
    ['HTML のリンク', '<a href="https://example.com/"><b id="link">x</b></a>'],
    ['SVG の href', '<svg><a href="https://example.com/"><text id="link">x</text></a></svg>'],
    [
      'SVG の xlink:href',
      '<svg><a xlink:href="https://example.com/"><text id="link">x</text></a></svg>',
    ],
  ])('外部へのリンクは新しいタブで開く: %s', async (_, html) => {
    expect(await click(html)).toEqual(newTab);
  });

  it.each([
    ['ページの中の節', '<a id="link" href="#end">x</a>'],
    ['http(s) 以外', '<a id="link" href="mailto:a@example.com">x</a>'],
    ['URL として読めない', '<a id="link" href="https://[">x</a>'],
    ['href がない', '<a id="link">x</a>'],
  ])('そのほかのリンクには手を加えない: %s', async (_, html) => {
    expect(await click(html)).toEqual(untouched);
  });
});

describe('スクリプトを止めた HTML', () => {
  /** 応答の HTML を、その文字コードで読んだブラウザーの中の要素 */
  const opened = async (html: Buffer, charset = 'utf-8') => {
    const response = await frameOf(html, true);
    const text = new TextDecoder(charset).decode(await response.arrayBuffer());
    return new JSDOM(text).window.document;
  };

  /** 外を指したままの行き先 */
  const outside = (document: { querySelectorAll(selector: string): Iterable<Element> }) =>
    [...document.querySelectorAll('*')]
      .flatMap((element) => [...element.attributes])
      .filter(({ name, value }) => /^(?:xlink:)?href$/.test(name) && !value.startsWith('#'))
      .map(({ value }) => value);

  it.each([
    ['先読み', '<link rel="prerender" href="//example.com">'],
    ['大文字の先読み', '<LINK/rel="preconnect" href="//example.com">'],
  ])('CSP で止まらない先読みをさせない: %s', async (_, tag) => {
    const document = await opened(Buffer.from(`<!doctype html>${tag}<p>本文</p>`));
    expect(document.querySelector('link').rel).toBe('stylesheet');
  });

  it('ISO-2022-JP の文字の切り替えをはさんで、タグの名前を分けて書かせない', async () => {
    const split = '<!doctype html><l\x1b(Bink rel="prerender" href="//example.com">';
    expect((await opened(Buffer.from(split), 'iso-2022-jp')).querySelector('link')).toBeNull();
  });

  it.each([
    ['行き先', '<iframe\nSRC="//example.com"></iframe>'],
    ['中の文書', '<iframe srcdoc="&lt;link rel=prerender href=//example.com>"></iframe>'],
  ])('枠を空にする: %s', async (_, tag) => {
    const frame = (await opened(Buffer.from(`<!doctype html>${tag}`))).querySelector('iframe');
    expect([frame.getAttribute('src'), frame.getAttribute('srcdoc')]).toEqual(['', '']);
  });

  it.each([
    ['外部', '<a id="x" href="https://example.com/">x</a>'],
    ['画像の地図', '<map><area target="_self" href="//example.com"></map>'],
    ['SVG', '<svg><a xlink:href="//example.com"><text>x</text></a></svg>'],
    ['節に見せかけた外部', '<a href="//example.com" href="#end">x</a>'],
    ['属性の値に書いた節', `<a title=' href="#end' href="//example.com">x</a>`],
    ['ほかの読み替えで引用符を閉じる', '<a title="<set href=//example.com " href="#end">x</a>'],
    ['HTML では空白でない 0xA0', '<a \xa0href="#end" href="//example.com">x</a>'],
    ['埋め込んだ文書', '<a href="data:text/html,x">x</a>'],
    ['引用符の中の <', '<a title="<" href="//example.com">x</a>'],
    ['大文字と、= の前後の空白', '<a HREF\n=\t//example.com>x</a>'],
    ['Firefox でリンクになる数式', '<math><mtext href="//example.com">x</mtext></math>'],
    ['数式の中の知らない名前', '<math><foo href="//example.com">x</foo></math>'],
  ])('どのタグのリンクの行き先も消す: %s', async (_, tag) => {
    const html = Buffer.from(`<!doctype html>${tag}`, 'latin1');
    expect(outside(await opened(html, 'windows-1252'))).toEqual([]);
  });

  it('とても長いタグの途中で分けても、リンクの行き先を消す', async () => {
    const tail = ' href = "//example.com">x</a>';
    for (let before = 0; before <= tail.length; before++) {
      const tag = '<a title="'.padEnd(PIECE_BYTES - 1 - before, 'A');
      const document = await opened(Buffer.from(`${tag}"${tail}`));
      expect(outside(document), `境目は ${before} 文字目`).toEqual([]);
    }
  });

  it.each([
    ['文の中', '<pre>&lt;a href="https://example.com/"></pre>'],
    ['属性の値', `<p title='href="https://example.com/"'>`],
  ])('リンクでない href の文字は、見た目を変えない: %s', async (_, tag) => {
    const document = await opened(Buffer.from(`<!doctype html>${tag}`));
    const { textContent, title } = document.querySelector('pre, p');
    expect(textContent + title).toContain('href="https://example.com/"');
  });

  it.each([
    [
      '属性で選ぶ書き方',
      'a[href="https://example.com/"], a[xlink|href="https://example.com/"], .b {}',
    ],
    [
      '埋め込んだ SVG',
      `.b { background: url("data:image/svg+xml,<svg><use xlink:href='%23a'/></svg>") }`,
    ],
  ])('CSS の属性セレクターと、CSS に埋め込んだ SVG の中の節は変えない: %s', async (_, css) => {
    const document = await opened(Buffer.from(`<!doctype html><style>${css}</style>`));
    expect(document.querySelector('style').textContent).toBe(css);
  });

  it('長い CSS を分ける境目が属性セレクターのどこに来ても、変えない', async () => {
    const selector = 'a[href="//example.com"],a[xlink|href="//example.com"]{}';
    for (let before = 0; before <= selector.length; before++) {
      const css = `${'x'.repeat(PIECE_BYTES - before)}${selector}`;
      // <style> までを先の分にし、CSS だけを 1 MiB の境目で分ける
      const pieces = async function* () {
        yield Buffer.from('<!doctype html><style>');
        yield Buffer.from(css.slice(0, PIECE_BYTES));
        yield Buffer.from(css.slice(PIECE_BYTES));
      };
      const body = await (await htmlFrameResponse({ size: css.length, pieces }, true)).text();
      expect(body.endsWith(selector), `境目は ${before} 文字目`).toBe(true);
    }
  });

  it('埋め込んだ（data: の）画像と見た目の指定は残す', async () => {
    const html = '<link href="data:text/css,"><svg><image href="data:image/png;base64,AA"/></svg>';
    const document = await opened(Buffer.from(`<!doctype html>${html}`));
    expect(document.querySelectorAll('[href^="data:"]')).toHaveLength(2);
  });

  it('ページの中の節へのリンクは残す', async () => {
    const document = await opened(Buffer.from('<!doctype html><a class="toc" href="#end">x</a>'));
    expect(document.querySelector('a').outerHTML).toBe('<a class="toc" href="#end">x</a>');
  });

  it('SVG の動きでリンク先を替えさせない', async () => {
    const link = '<svg><a href="#x"><set attributeName="href" to="//example.com"/></a></svg>';
    const document = await opened(Buffer.from(`<!doctype html>${link}`));
    expect(document.querySelector('set').getAttribute('attributeName')).toBe('');
  });

  it('分けて送る境目がタグのどの位置に来ても読み替え、スクリプトの知らせは終わりに 1 回だけ出す', async () => {
    const tags = '<link rel="prerender" href="//example.com"><script></script>';
    const doctype = '<!doctype html>';
    // 1 MiB の境目を、1 文字ずつずらして tags の初めから終わりまで動かす
    for (let before = 0; before <= tags.length; before++) {
      const text = 'x'.repeat(PIECE_BYTES - doctype.length - before);
      const html = Buffer.from(`${doctype}${text}${tags}${text}`);
      const body = await (await frameOf(html, true)).text();
      const sent = body.slice(doctype.length).replaceAll(text, '');
      expect(sent, `境目は tags の ${before} 文字目`).toMatch(
        /^<link rel="stylesheet" rel="prerender" hre&#102;="\/\/example.com"><script><\/script>\n<p style="[^"]*">[^<]*<br>[^<]*<\/p>\n$/,
      );
    }
  });

  it('1 つのタグがとても長くても、ためずに届いた分から送る', async () => {
    let read = 0;
    const tag = Buffer.from('<img src="data:'.padEnd(PIECE_BYTES, 'A'));
    const pieces = async function* () {
      for (read = 1; read <= 3; read++) yield read === 1 ? tag : Buffer.alloc(PIECE_BYTES, 'A');
    };
    const response = await htmlFrameResponse({ size: 3 * PIECE_BYTES, pieces }, true);
    const body = response.body?.getReader();
    expect((await body?.read())?.value?.length).toBe(PIECE_BYTES);
    expect(read).toBe(1);
  });

  it.each([
    ['UTF-8。文字が境目をまたぐ', 'あ', 'text/html; charset=utf-8'],
    ['UTF-8 でない。違いは 2 つ目の分だけにある', '\x82', 'text/html'],
    ['UTF-8 でない。文字の途中で終わる', '\xe3\x81', 'text/html'],
  ])('文字コードは、大きな HTML でも終わりまで見て決める: %s', async (_, last, type) => {
    const end = Buffer.from(last, last === 'あ' ? 'utf-8' : 'latin1');
    const html = Buffer.concat([
      Buffer.alloc(PIECE_BYTES - 1, 'x'),
      Buffer.from(last === 'あ' ? '' : 'xx'),
      end,
    ]);
    expect((await frameOf(html)).headers.get('content-type')).toBe(type);
  });

  it('ほかのバイトは変えない', async () => {
    const html = Buffer.from([...Buffer.from('<!doctype html><p>'), 0x82, 0xa0, 0xff, 0x0a]);
    const body = Buffer.from(await (await frameOf(html, true)).arrayBuffer());
    expect(body.subarray(0, html.length)).toEqual(html);
  });
});
