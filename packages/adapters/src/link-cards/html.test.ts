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

  it('閉じないタグが続くページは、深くなった所で読むのをやめ、それまでに読めたものを使う', () => {
    const deep = (depth: number) =>
      `<title>題</title>${'<b>'.repeat(depth)}<meta name="description" content="説明">`;
    expect(readPageMeta(deep(200))).toEqual({ title: '題', description: '説明', image: null });
    expect(readPageMeta(deep(170_000))).toEqual({ title: '題', description: null, image: null });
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
  // 「題」の Shift_JIS
  const sjis = Buffer.from([0x91, 0xe8]);

  it.each([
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
    ['BOM（宣言より優先する）', Buffer.from('\ufeff<title>題'), 'text/html; charset=shift_jis'],
    ['UTF-16 の BOM', Buffer.from('\ufeff<title>題', 'utf16le'), 'text/html'],
  ])('文字コードを決める: %s', (_, bytes, contentType) => {
    expect(decodePage(bytes, contentType)).toMatch(/<title>題$/);
  });
});
