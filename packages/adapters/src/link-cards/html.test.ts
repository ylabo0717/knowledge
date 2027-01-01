import { describe, expect, it } from 'vitest';
import { decodePage, readPageMeta } from './html.js';

describe('readPageMeta', () => {
  it('Open Graph を優先し、文字参照を解いて読む', () => {
    const html = `<!doctype html><html><head><title>ページの題</title>
      <meta name="description" content="検索用の説明">
      <meta name="twitter:title" content="ほかの題">
      <meta property="og:title" content="A &amp; B &quot;入門&quot;">
      <meta property="og:description" content="共有用の説明">
      <meta property="og:image" content="/cover.png?a=1&amp;b=2">
      <meta property="og:image" content="/second.png">
      </head><body></body></html>`;
    expect(readPageMeta(html)).toEqual({
      title: 'A & B "入門"',
      description: '共有用の説明',
      image: '/cover.png?a=1&b=2',
    });
  });

  it('name に書いた og:title、大文字、本文に書かれた meta も読み、空の値は飛ばす', () => {
    const html = `<META NAME="OG:Title" CONTENT="題"><body>
      <meta property="og:description" content="  "><meta name="description" content="説明">`;
    expect(readPageMeta(html)).toEqual({ title: '題', description: '説明', image: null });
  });

  it('共有用の情報がなければ title 要素を使う。script やコメントや svg の中の題とは取り違えない', () => {
    const head = `<script>"<title>偽1</title>"</script><!-- <title>偽2</title> -->`;
    const svg = '<body><svg><title>偽3</title></svg>';
    expect(readPageMeta(`${head}<title>本物 &lt;1&gt;</title>${svg}`).title).toBe('本物 <1>');
    expect(readPageMeta(head + svg).title).toBeNull();
  });

  it('途中で切れた HTML でも、読めた所までを使う', () => {
    expect(readPageMeta('<title>題</title><meta property="og:image" content="/a.pn')).toEqual({
      title: '題',
      description: null,
      image: null,
    });
    expect(readPageMeta('')).toEqual({ title: null, description: null, image: null });
  });
});

describe('decodePage', () => {
  // 「題」の Shift_JIS と EUC-JP
  const sjis = Buffer.from([0x91, 0xe8]);
  const euc = Buffer.from([0xc2, 0xea]);

  it.each([
    ['Content-Type', Buffer.concat([Buffer.from('<title>'), sjis]), 'text/html; charset=Shift_JIS'],
    [
      '先頭の meta',
      Buffer.concat([Buffer.from('<meta charset="euc-jp"><title>'), euc]),
      'text/html',
    ],
    [
      '古い書き方の meta',
      Buffer.concat([
        Buffer.from(
          '<meta http-equiv="Content-Type" content="text/html; charset=shift_jis"><title>',
        ),
        sjis,
      ]),
      'text/html',
    ],
    ['何もなければ UTF-8', Buffer.from('<title>題'), 'text/html'],
    ['知らない文字コードなら UTF-8', Buffer.from('<title>題'), 'text/html; charset=unknown-1'],
    ['BOM（宣言より優先する）', Buffer.from('\ufeff<title>題'), 'text/html; charset=shift_jis'],
    ['UTF-16 の BOM', Buffer.from('\ufeff<title>題', 'utf16le'), 'text/html'],
  ])('文字コードを決める: %s', (_, bytes, contentType) => {
    expect(decodePage(bytes, contentType)).toMatch(/<title>題$/);
  });
});
