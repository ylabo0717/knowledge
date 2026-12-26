// @ts-expect-error 型（@types/jsdom）は DOM の型を API 全体に足してしまうので入れない
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { htmlFrameResponse } from './html-frame.js';

describe('投稿された HTML の中のリンク', () => {
  /** 応答の HTML を開いて #link を押したあとの、リンクの target と rel */
  const click = async (html: string) => {
    const response = htmlFrameResponse(new TextEncoder().encode(html), 'no-store');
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
