import { describe, expect, it } from 'vitest';
import {
  currentAnchor,
  followScroll,
  missingSection,
  readingLine,
  sectionSelection,
  sectionTarget,
  tocItems,
} from './toc';

const h = (depth: number, text: string) => ({ depth, text, anchor: text });

describe('目次', () => {
  it('いちばん浅い見出しから 3 段までを並べ、段は浅い見出しからの深さにする', () => {
    expect(tocItems([h(2, 'A'), h(3, 'B'), h(4, 'C'), h(5, 'D'), h(2, 'E')])).toEqual([
      { anchor: 'A', text: 'A', level: 0 },
      { anchor: 'B', text: 'B', level: 1 },
      { anchor: 'C', text: 'C', level: 2 },
      { anchor: 'E', text: 'E', level: 0 },
    ]);
  });

  it('最初の見出しが浅くなくても、いちばん浅い見出しを 0 段にする', () => {
    expect(tocItems([h(3, 'A'), h(1, 'B')]).map((item) => item.level)).toEqual([2, 0]);
  });

  it('文字のない見出しは目次に出さない', () => {
    expect(tocItems([h(2, 'A'), h(2, ''), h(2, 'B')]).map((item) => item.text)).toEqual(['A', 'B']);
    expect(tocItems([h(2, 'A'), h(2, '')])).toEqual([]);
  });

  it('見出しが 1 つ以下なら目次を出さない', () => {
    expect(tocItems([])).toEqual([]);
    expect(tocItems([h(2, 'A')])).toEqual([]);
  });

  it('深い見出しを除いて 1 つしか残らなければ、目次を出さない', () => {
    expect(tocItems([h(1, 'A'), h(4, 'B'), h(5, 'C')])).toEqual([]);
  });
});

describe('いま読んでいる見出し', () => {
  const tops = [
    { anchor: 'A', top: 100 },
    { anchor: 'B', top: 400 },
    { anchor: 'C', top: 900 },
  ];
  const view = (line: number) => ({ line, bottom: 3000 });

  it('上端が線より上にある見出しのうち、最後のもの', () => {
    expect(currentAnchor(tops, view(450))).toBe('B');
    expect(currentAnchor(tops, view(400))).toBe('B');
    expect(currentAnchor(tops, view(2000))).toBe('C');
  });

  it('最初の見出しより上を読んでいる間は、どれでもない', () => {
    expect(currentAnchor(tops, view(99))).toBeUndefined();
  });

  it('選んだ見出しは、線まで上がらなくても画面に見えている間は、いま読んでいる見出しにする', () => {
    // 本文の終わりの短い節は、それ以上スクロールできずに線まで上がらない
    expect(currentAnchor(tops, { line: 300, bottom: 1000 }, 'C')).toBe('C');
  });

  it('選んだ見出しが画面の下に外れたら、線で決める', () => {
    expect(currentAnchor(tops, { line: 300, bottom: 800 }, 'C')).toBe('A');
  });

  it('選んだ見出しより後の見出しが線を越えたら、そちらにする', () => {
    expect(currentAnchor(tops, { line: 450, bottom: 1000 }, 'A')).toBe('B');
  });

  it('目次にない節を選んでいても（#comments など）、線で決める', () => {
    expect(currentAnchor(tops, { line: 450, bottom: 1000 }, 'comments')).toBe('B');
  });
});

describe('いま読んでいる見出しを決める線', () => {
  it('見えている所（上に残るヘッダーの下から画面の下まで）の、上から 3 分の 1', () => {
    expect(readingLine(0, 900)).toBe(300);
    // 横向きのスマホ（高さ 390）でヘッダーが 90 残るとき。ヘッダーの下に止めた見出し（上から 136）も線より上になる
    expect(readingLine(90, 390)).toBe(190);
  });
});

describe('目次の欄の追従', () => {
  const pane = { top: 200, height: 300 };

  it('いまの項目が欄に見えていれば動かさない', () => {
    expect(followScroll(pane, { top: 200, height: 30 })).toBeUndefined();
    expect(followScroll(pane, { top: 470, height: 30 })).toBeUndefined();
  });

  it('欄の外（一部でも）にあれば、項目が欄の真ん中に来る位置へ送る', () => {
    expect(followScroll(pane, { top: 900, height: 30 })).toBe(765);
    expect(followScroll(pane, { top: 480, height: 30 })).toBe(345);
    expect(followScroll(pane, { top: 180, height: 30 })).toBe(45);
  });

  it('先頭より上には送らない', () => {
    expect(followScroll(pane, { top: 0, height: 30 })).toBe(0);
  });
});

describe('URL の節が本文にないか', () => {
  const page = new Set(['装置idの確認', '記録', 'comments']);
  const has = (id: string) => page.has(id);

  it('URL の # が指す要素がページになければ、その節の名前（アンカーを戻したもの）を返す', () => {
    expect(missingSection(`#${encodeURIComponent('装置の確認')}`, has)).toBe('装置の確認');
    expect(missingSection('#装置の確認', has)).toBe('装置の確認');
  });

  it('指す要素があれば（本文の見出し、コメントの欄など）null', () => {
    expect(missingSection(`#${encodeURIComponent('記録')}`, has)).toBeNull();
    expect(missingSection('#comments', has)).toBeNull();
  });

  it('URL に # がない、または空なら null', () => {
    expect(missingSection('', has)).toBeNull();
    expect(missingSection('#', has)).toBeNull();
  });

  it('戻せない書き方（% のあとが 16 進数でない）は、そのままの名前で扱う', () => {
    expect(missingSection('#100%', has)).toBe('100%');
  });
});

describe('sectionTarget', () => {
  const page = new Set(['記録', 'comments', '100%']);
  const has = (id: string) => page.has(id);

  it('URL の # が指すページの要素の id を返す（アンカーを戻したものでも、書いたままでも）', () => {
    expect(sectionTarget(`#${encodeURIComponent('記録')}`, has)).toBe('記録');
    expect(sectionTarget('#comments', has)).toBe('comments');
    expect(sectionTarget('#100%', has)).toBe('100%');
  });

  it('指す要素がない、または # がなければ null', () => {
    expect(sectionTarget(`#${encodeURIComponent('装置の確認')}`, has)).toBeNull();
    expect(sectionTarget('', has)).toBeNull();
    expect(sectionTarget('#', has)).toBeNull();
  });
});

describe('選んだ見出しの覚え方（ページで 1 つ。目次と読み位置の記録が同じものを使う）', () => {
  // 見出しの要素の代わり。同じアンカーでも、ほかのノートの見出しは別のもの
  const A = { id: 'A' };
  const B = { id: 'B' };
  const C = { id: 'C' };
  const at = (top: number, heading: { id: string }) => ({ anchor: heading.id, heading, top });
  // C は本文の終わりの短い節で、線（300）まで上がらない
  const tops = [at(100, A), at(200, B), at(700, C)];
  const view = { line: 300, bottom: 1000 };

  it('選んだ最後の短い節は、目次が測っても読み位置の記録が測っても、いま読んでいる節になる', () => {
    const selection = sectionSelection<{ id: string }>();
    expect(selection.current(tops, view)).toBe('B');
    selection.select(C);
    expect(selection.current(tops, view)).toBe('C');
    expect(selection.current(tops, view)).toBe('C');
  });

  it('選んだ見出しを測らないとき（目次に出さない深い見出し）は、選んだことを忘れない', () => {
    const selection = sectionSelection<{ id: string }>();
    selection.select(C);
    expect(selection.current(tops.slice(0, 2), view)).toBe('B');
    expect(selection.current(tops, view)).toBe('C');
  });

  it('選んだ見出しが画面から外れたら忘れ、戻ってきても線で決める', () => {
    const selection = sectionSelection<{ id: string }>();
    selection.select(C);
    expect(selection.current([at(100, A), at(200, B), at(1100, C)], view)).toBe('B');
    expect(selection.current(tops, view)).toBe('B');
  });

  it('ほかのノートの同じアンカーの見出しは、選んだ見出しにしない', () => {
    const selection = sectionSelection<{ id: string }>();
    selection.select({ id: 'C' });
    expect(selection.current(tops, view)).toBe('B');
  });

  it('選び直しを取り消せる', () => {
    const selection = sectionSelection<{ id: string }>();
    selection.select(C);
    selection.select(undefined);
    expect(selection.current(tops, view)).toBe('B');
  });
});
