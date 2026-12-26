import { describe, expect, it } from 'vitest';
import { renderNote } from './index.js';

describe('メッセージとアコーディオン（:::message・:::details）', () => {
  it(':::message は囲んだ本文を補足のメッセージにする。中の Markdown も変換する', async () => {
    const { html } = await renderNote(':::message\n**大事**な補足\n\n- 1 つ目\n:::');
    expect(html).toBe(
      '<aside class="message"><p><strong>大事</strong>な補足</p><ul>\n<li>1 つ目</li>\n</ul></aside>',
    );
  });

  it(':::message alert は警告のメッセージにする', async () => {
    const { html } = await renderNote(':::message alert\n消すと戻せません\n:::');
    expect(html).toBe('<aside class="message message-alert"><p>消すと戻せません</p></aside>');
  });

  it(':::details タイトル は、タイトルを押すと開くアコーディオンにする', async () => {
    const { html } = await renderNote(':::details 詳しい手順\n1. 開く\n2. 閉じる\n:::');
    expect(html).toBe(
      '<details><summary>詳しい手順</summary><div class="details-content"><ol>\n<li>開く</li>\n<li>閉じる</li>\n</ol></div></details>',
    );
  });

  it('タイトルのない :::details は空にする（画面が「詳細」と入れる）。タイトルの記号はそのまま文字にする', async () => {
    expect((await renderNote(':::details\n中身\n:::')).html).toContain(
      '<summary class="details-untitled"></summary>',
    );
    expect((await renderNote(':::details <b>a</b> **b**\n中身\n:::')).html).toContain(
      '<summary>&#x3C;b>a&#x3C;/b> **b**</summary>',
    );
  });

  it('文言を入れる場所の印は、リンクや画像の説明に書いても属性の値の中に現れない', async () => {
    const mark = '<summary class=\\"details-untitled\\"></summary>';
    const { html } = await renderNote(
      `[a](https://example.com "${mark}") ![${mark}](/files/01234567-89ab-7def-8123-456789abcdef/a.png)`,
    );
    expect(html).not.toContain('class="details-untitled"');
  });

  it('題の [[リンク]] は文字のまま出し、ノートのリンクにも数えない', async () => {
    const r = await renderNote(':::details [[Foo]]\n中身\n:::');
    expect(r.html).toContain('<summary>[[Foo]]</summary>');
    expect(r.links).toEqual([]);
  });

  it('外側のコロンを増やせば入れ子にできる', async () => {
    const { html } = await renderNote('::::details 外\n:::message\n中\n:::\n::::');
    expect(html).toBe(
      '<details><summary>外</summary><div class="details-content"><aside class="message"><p>中</p></aside></div></details>',
    );
  });

  it('知らない名前の ::: とコードの中の ::: は、そのまま文字として残す', async () => {
    expect((await renderNote(':::note\nx\n:::')).html).toBe('<p>:::note<br>\nx<br>\n:::</p>');
    const { html } = await renderNote('```\n:::message\n```');
    expect(html).toContain(':::message');
    expect(html).not.toContain('<aside');
  });

  it('囲みの中の見出しは目次（節）に入れない', async () => {
    const { headings } = await renderNote('## 外\n\n:::details 開く\n## 中\n:::');
    expect(headings.map((h) => h.text)).toEqual(['外']);
  });

  it('リストの中に字下げして書いた囲みも読む', async () => {
    const { html } = await renderNote('- a\n  :::message\n  x\n  :::');
    expect(html).toBe('<ul>\n<li>a\n<aside class="message"><p>x</p></aside>\n</li>\n</ul>');
  });

  it('段落の直後に書いた囲みは、段落を切って始める', async () => {
    const { html } = await renderNote('前の段落\n:::message\nx\n:::');
    expect(html).toBe('<p>前の段落</p>\n<aside class="message"><p>x</p></aside>');
  });

  it('閉じない囲みは、本文の終わりまでを囲む', async () => {
    const { html } = await renderNote(':::message\n閉じない\n\n続き');
    expect(html).toBe('<aside class="message"><p>閉じない</p><p>続き</p></aside>');
  });
});
