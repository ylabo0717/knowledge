// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { anchorsIn } from './publish-confirm';

describe('変換の結果の HTML にあるリンク（anchorsIn）', () => {
  it('行き先と、タグを除いて文字参照を戻した文字を、出てきた順に返す', () => {
    const html = [
      '<p><a href="/notes/1?a=1&#x26;b=2">読書 <strong>[A&#x26;B]</strong></a></p>',
      '<p><a title="x > y" href="/notes/2">手順</a> <a href="/notes/3" title="A > B">設計</a></p>',
      '<p><a href="/notes/4"><img src="/files/x/a.png" alt="図"></a></p>',
    ].join('\n');
    expect(anchorsIn(html)).toEqual([
      { href: '/notes/1?a=1&b=2', text: '読書 [A&B]' },
      { href: '/notes/2', text: '手順' },
      { href: '/notes/3', text: '設計' },
      { href: '/notes/4', text: '' },
    ]);
  });

  it('コードの中・画像・属性の値の中の URL と、行き先のない a は返さない', () => {
    const html = [
      '<pre><code>GET /notes/1 &#x3C;a href="/notes/1">x&#x3C;/a></code></pre>',
      '<img src="/notes/1" alt="<a href=/notes/1>x</a>">',
      '<a>行き先なし</a>',
    ].join('\n');
    expect(anchorsIn(html)).toEqual([]);
  });
});
