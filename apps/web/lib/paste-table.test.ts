// @vitest-environment jsdom
import { renderNote } from '@knowledge/markdown';
import { expect, it } from 'vitest';
import { convertTableOffer, pasteTransactions, tableOffer } from './paste-commands';
import { richMarkdown } from './rich-markdown';
import { apply, stateOf } from './testing/marked-state';

async function published(text: string, rows: string) {
  const html = `<table><tr><th>項目</th><th>値</th></tr>${rows}</table>`;
  const pasted = { text: `項目\t値\n${text}`, html, plain: false };
  const state = pasteTransactions(stateOf('', tableOffer), pasted, (h, t) =>
    richMarkdown(h, t, 'https://example.org'),
  )?.at(-1)?.state;
  if (!state) throw new Error('表の案内がない');
  expect(state.doc.toString()).toBe(pasted.text);
  const md = apply(convertTableOffer(true), state).doc.toString();
  const rendered = await renderNote(md, {
    resolveTitle: () => '0190c3a2-1111-7000-8000-00000000000a',
  });
  return new DOMParser().parseFromString(rendered.html, 'text/html');
}

it('表にした値を公開しても、記法をリンクや装飾に変えない', async () => {
  const values = [
    '__init__',
    '0012',
    'A|B',
    String.raw`C:\work\_in`,
    '&copy;',
    '~~OFF~~',
    '[[製造用語]]',
    '[名前](https://example.org)',
  ];
  const doc = await published(
    values.map((v) => `例\t${v}`).join('\n'),
    values.map((v) => `<tr><td>例</td><td>${v.replaceAll('&', '&amp;')}</td></tr>`).join(''),
  );
  expect([...doc.querySelectorAll('td:last-child')].map((cell) => cell.textContent)).toEqual(
    values,
  );
  expect(doc.querySelector('a,del,strong')).toBeNull();
});

it('指数、取消線、改行を公開後にも読み取れる', async () => {
  const doc = await published(
    '倍率\t102\n型番\tB-21\n実行\tstart\nstop',
    '<tr><td>倍率</td><td>10<sup>2</sup></td></tr><tr><td>型番</td><td><del>B-21</del></td></tr><tr><td>実行</td><td>start<br>stop</td></tr>',
  );
  expect(doc.body.textContent).toContain('10^2');
  expect(doc.querySelector('del')?.textContent).toBe('B-21');
  expect(doc.querySelector('td br')?.parentElement?.innerHTML).toMatch(/start<br>\s*stop/);
});

it('縦結合した担当は次の行にも残し、空欄は埋めない', async () => {
  const doc = await published(
    '製造\t開始\n点検\n\t搬送',
    '<tr><td rowspan="2">製造</td><td>開始</td></tr><tr><td>点検</td></tr><tr><td></td><td>搬送</td></tr>',
  );
  expect([...doc.querySelectorAll('td:first-child')].map((cell) => cell.textContent)).toEqual([
    '製造',
    '製造',
    '',
  ]);
});

it('改行がない表でも表示用の文字列で指数と取り消しを失わない', async () => {
  const doc = await published(
    '倍率\t102\n型番\tB-21',
    '<tr><td>倍率</td><td>10<sup>2</sup></td></tr><tr><td>型番</td><td><del>B-21</del></td></tr>',
  );
  expect(doc.body.textContent).toContain('10^2');
  expect(doc.querySelector('del')?.textContent).toBe('B-21');
});
