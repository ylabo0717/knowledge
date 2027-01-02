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
  return copySelected(target);
}
function copySelected(target: Element = body) {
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

const two = '<ul><li>売上</li><li>課題</li></ul>';

it.each([
  ['箇条書きのない本文', '<p>はじめに</p><p>おわり</p>'],
  ['節の関連のノートの行', two.replace('<ul>', '<ul class="section-relations">')],
  ['閉じた折りたたみの中の項目', `<details><summary>補足</summary>${two}</details>`],
  ['目印に使う符号がコードにある本文', two.replace('売上', '<code>a \uFDD0b</code>')],
])('%sは、ブラウザーの写し方に任せる', (_, html) => {
  expect(copyAll(html)).toBeNull();
});

it('入力欄の中で写すときは、本文の選択が残っていても、入力欄の写し方に任せる', () => {
  expect(copyAll(two)).not.toBeNull();
  expect(copyAll(two, input)).toBeNull();
});

it('貼った先で開けるよう画像と動画の場所を省かずに書き、リンクにはいつも色と下線を書く', () => {
  const box = pasted(
    `${two}<img src="/files/1/a.jpg" srcset="/files/1/a.jpg?size=cover 1600w" alt="">
<video src="/files/2/b.mp4"></video><a href="/notes/1" style="text-decoration-line: none">カード</a>`,
  );
  expect(box.querySelector('img')?.hasAttribute('srcset')).toBe(false);
  expect(box.querySelector('video')?.getAttribute('src')).toBe(
    'http://localhost:3000/files/2/b.mp4',
  );
  expect(box.querySelector('a')?.style.color).not.toBe('');
  expect(box.querySelector('a')?.style.textDecorationLine).toBe('none');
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

it('閉じた折りたたみは題だけを書式つきの中身に入れ、開いていれば中身も入れる', () => {
  const details = (open: string) =>
    pasted(`${two}<details${open}><summary>補足</summary><div>説明</div></details>`).textContent;
  expect(details('')).toBe('売上課題補足');
  expect(details(' open')).toBe('売上課題補足説明');
});

it('Firefox が段ごとに足す空きは取り除き、記号の前の空きを Markdown の段にそろえる', () => {
  body.innerHTML = '<ul><li>議題<ul><li>会場</li></ul></li></ul>';
  // Firefox は、選んだ文字を読むと、項目の前に段の数だけ 4 つの空きを足す
  const asFirefox = () =>
    [...body.querySelectorAll('li')]
      .map((li, depth) => `${'    '.repeat(depth + 1)}${ownText(li)}`)
      .join('\n');
  const ownText = (li: Element) =>
    [...li.childNodes].map((node) => (node.nodeName === 'UL' ? '' : node.textContent)).join('');
  document.getSelection()?.selectAllChildren(body);
  vi.spyOn(Selection.prototype, 'toString').mockImplementation(asFirefox);
  expect(copySelected()?.get('text/plain')).toBe('- 議題\n  - 会場');
  vi.restoreAllMocks();
});

it('読む人が自分用に付けたチェックも、画面に見えているとおりに写す', () => {
  const html = '<ul><li><input type="checkbox">予約</li><li><input type="checkbox">案内</li></ul>';
  copyAll(html);
  const first = body.querySelector('input');
  if (first) first.checked = true;
  const data = copySelected();
  expect(data?.get('text/plain')).toContain('- [x] 予約');
  expect(data?.get('text/html')).toMatch(/<input[^>]* checked/);
});

it('いまの色と太さを書式つきの中身に書く', () => {
  const box = pasted(
    '<ul style="color: rgb(1, 2, 3)"><li>売上</li><li><b style="font-weight: 700">課題</b></li></ul>',
  );
  expect(box.querySelector('ul')?.style.color).toBe('rgb(1, 2, 3)');
  expect(box.querySelector('li')?.style.color).toBe('');
  expect(box.querySelector('b')?.style.fontWeight).toBe('700');
});
