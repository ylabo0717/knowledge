// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { BodyCopy } from './body-copy';

let root: Root;
const body = document.createElement('div');
body.className = 'note-body';
const input = document.createElement('input');

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(body, input, host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <WithMessages>
        <BodyCopy />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** html の本文をすべて選んで写す。ブラウザーに任せたときは null */
function copyAll(html: string, target: Element = body) {
  body.innerHTML = html;
  document.getSelection()?.selectAllChildren(body);
  const data = new Map<string, string>();
  const event = Object.assign(new Event('copy', { bubbles: true, cancelable: true }), {
    clipboardData: { setData: (type: string, value: string) => data.set(type, value) },
  });
  target.dispatchEvent(event);
  return event.defaultPrevented ? data : null;
}
const pasted = (html: string) => {
  const box = document.createElement('div');
  box.innerHTML = copyAll(html)?.get('text/html') ?? '';
  return box;
};

it('箇条書きのない本文は、ブラウザーの写し方に任せる', () => {
  expect(copyAll('<p>はじめに</p><p>おわり</p>')).toBeNull();
});

it('書式つきの中身に、リンクの行き先・画像・済みと未済を残し、ボタンと見えない部品は入れない', () => {
  const box = pasted(
    `<h2>題<a href="#h" style="opacity: 0">印</a></h2><ul><li><a href="/notes/1">議題</a></li>
<li><input type="checkbox" checked disabled>予約<button>拡大</button></li>
<li><input type="checkbox" disabled><img src="/files/1/a.png" alt="図"><span style="display: none">裏</span></li></ul>`,
  );
  expect(box.querySelector('li a')?.getAttribute('href')).toBe('http://localhost:3000/notes/1');
  expect(box.querySelector('img')?.getAttribute('src')).toBe('http://localhost:3000/files/1/a.png');
  expect([...box.querySelectorAll('input')].map((one) => one.checked)).toEqual([true, false]);
  expect(box.textContent?.replace(/\s/g, '')).toBe('題議題予約');
});

it('いまの色と太さを書式つきの中身に書く', () => {
  const box = pasted(
    '<ul style="color: rgb(1, 2, 3)"><li>売上</li><li><b style="font-weight: 700">課題</b></li></ul>',
  );
  expect(box.querySelector('ul')?.style.color).toBe('rgb(1, 2, 3)');
  expect(box.querySelector('li')?.style.color).toBe('');
  expect(box.querySelector('b')?.style.fontWeight).toBe('700');
});
