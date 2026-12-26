import { describe, expect, it } from 'vitest';
import {
  parseSearchOrigin,
  parseSectionLink,
  recheckedHeading,
  revisionTextPath,
  type SearchOrigin,
  type SectionLink,
  sectionLanding,
  sectionLinkPath,
} from './section-link';

const ID = '0b8f7c2e-1d3a-4c5b-9e6f-7a8b9c0d1e2f';
const BASE = 'https://knowledge.example.com';

/** 画面のサーバーが受け取る形（Next.js の searchParams）に、パスの検索の部分を読む */
const paramsOf = (path: string): Record<string, string | string[]> => {
  const params: Record<string, string | string[]> = {};
  for (const [key, value] of new URL(path, BASE).searchParams) {
    const previous = params[key];
    params[key] = previous === undefined ? value : [previous, value].flat();
  }
  return params;
};

describe('最新のこの節のリンク', () => {
  it('ノートの読む画面に、読んでいた版の番号と見出しのアンカーだけを付ける', () => {
    const url = new URL(sectionLinkPath(ID, { revision: 3, heading: '確認' }), BASE);
    expect(url.pathname).toBe(`/notes/${ID}`);
    expect([...url.searchParams.keys()]).toEqual(['revision', 'heading']);
    expect(url.searchParams.get('revision')).toBe('3');
    expect(url.searchParams.get('heading')).toBe('確認');
    // ページの中の位置（#）は付けない。着いた画面が、版を比べてから移るかを決める
    expect(url.hash).toBe('');
  });

  it('日本語・記号・重複した見出しのアンカーも、送り先で同じアンカーに戻る', () => {
    for (const heading of ['確認', '確認-1', '【重要】記号--100-の扱い', 'a&b=c#d%e+f', 'ｶﾅ ★→']) {
      const link: SectionLink = { revision: 12, heading };
      const path = sectionLinkPath(ID, link);
      // チャットやメールで切れないよう、ASCII の文字だけで書く
      expect(path).toMatch(/^[\x21-\x7e]+$/);
      expect(parseSectionLink(paramsOf(path))).toEqual(link);
    }
  });
});

describe('この版の全文のリンク', () => {
  it('版の画面の Markdown の全文（?view=full）を指し、節の位置は付けない', () => {
    expect(revisionTextPath(ID, 3)).toBe(`/notes/${ID}/revisions/3?view=full`);
  });
});

describe('URL の節へのリンクを読む', () => {
  it('版の番号と見出しの両方がそろったときだけ読む', () => {
    expect(parseSectionLink({ revision: '3', heading: '確認' })).toEqual({
      revision: 3,
      heading: '確認',
    });
    expect(parseSectionLink({})).toBeNull();
    expect(parseSectionLink({ revision: '3' })).toBeNull();
    expect(parseSectionLink({ heading: '確認' })).toBeNull();
    expect(parseSectionLink({ revision: '3', heading: '' })).toBeNull();
  });

  it('版の番号は 1 以上の整数を、先頭に 0 を付けずに書いたものだけ', () => {
    for (const revision of ['0', '-1', '01', '1.5', 'abc', '', '99999999999999999999']) {
      expect(parseSectionLink({ revision, heading: '確認' })).toBeNull();
    }
  });

  it('同じ名前が 2 つ以上あれば、どれを指すか決められないので読まない', () => {
    expect(parseSectionLink({ revision: ['3', '4'], heading: '確認' })).toBeNull();
    expect(parseSectionLink({ revision: '3', heading: ['確認', '作業'] })).toBeNull();
  });
});

describe('リンクで着いたとき', () => {
  const headings = [
    { depth: 2, text: '準備', anchor: '準備' },
    { depth: 2, text: '確認', anchor: '確認' },
    { depth: 2, text: '確認', anchor: '確認-1' },
  ];
  const note = (revision: number) => ({ id: ID, revision, headings });

  it('リンクを作ったときと同じ版で節があれば、その節へ移る', () => {
    expect(sectionLanding({ revision: 3, heading: '確認-1' }, note(3), null)).toEqual({
      kind: 'same',
      heading: '確認-1',
    });
  });

  it('版が変わっていれば、同じアンカーの節があっても移らずに、いまの版のその節を添えて知らせる', () => {
    expect(sectionLanding({ revision: 3, heading: '確認-1' }, note(5), null)).toEqual({
      kind: 'revised',
      from: 3,
      to: 5,
      heading: '確認-1',
      text: '確認',
    });
  });

  it('いまの版にその節がなければ、版が同じでもないと知らせる', () => {
    expect(sectionLanding({ revision: 3, heading: '確認-2' }, note(5), null)).toEqual({
      kind: 'missing',
      from: 3,
      to: 5,
      heading: '確認-2',
    });
    expect(sectionLanding({ revision: 5, heading: '確認-2' }, note(5), null)).toEqual({
      kind: 'missing',
      from: 5,
      to: 5,
      heading: '確認-2',
    });
  });
});

describe('検索の結果の「該当箇所へ」で着いたとき', () => {
  const headings = [
    { depth: 2, text: '原因', anchor: '原因' },
    { depth: 2, text: '装置IDを4桁に戻す', anchor: '装置idを4桁に戻す' },
  ];
  const note = (revision: number) => ({ id: ID, revision, headings });
  /** 検索の画面がタブに残したもの。版 3 の「装置IDを4桁に戻す」の節で E104 に一致した */
  const origin: SearchOrigin = {
    id: ID,
    revision: 3,
    heading: '装置idを4桁に戻す',
    q: 'E104 先頭ゼロ',
    match: 'all',
    back: '/search?q=E104+%E5%85%88%E9%A0%AD%E3%82%BC%E3%83%AD&match=all',
  };
  const link: SectionLink = { revision: 3, heading: '装置idを4桁に戻す' };

  it('検索したときと同じ版なら、リンクで着いたときと同じくその節へ移る', () => {
    expect(sectionLanding(link, note(3), origin)).toEqual({
      kind: 'same',
      heading: '装置idを4桁に戻す',
    });
  });

  it('検索したあとに公開し直されて版が違えば、同じアンカーの節があっても移らず、検索した言葉と一致のしかたで一致を確かめ直す', () => {
    expect(sectionLanding(link, note(4), origin)).toEqual({
      kind: 'recheck',
      q: 'E104 先頭ゼロ',
      match: 'all',
      back: origin.back,
    });
  });

  it('おすすめで探した検索から来たら、おすすめのまま確かめ直す（意味だけで見つけた節も、確かめ直した結果の見出しへ移る）', () => {
    const hybrid: SearchOrigin = {
      ...origin,
      match: 'hybrid',
      back: '/search?q=E104+%E5%85%88%E9%A0%AD%E3%82%BC%E3%83%AD&match=hybrid',
    };
    expect(parseSearchOrigin(JSON.stringify(hybrid))).toEqual(hybrid);
    expect(sectionLanding(link, note(4), hybrid)).toEqual({
      kind: 'recheck',
      q: 'E104 先頭ゼロ',
      match: 'hybrid',
      back: hybrid.back,
    });
  });

  it('いまの版にその節がなくても、検索した言葉で一致を確かめ直す', () => {
    const gone = { id: ID, revision: 4, headings: [{ depth: 2, text: '原因', anchor: '原因' }] };
    expect(sectionLanding(link, gone, origin)).toEqual({
      kind: 'recheck',
      q: 'E104 先頭ゼロ',
      match: 'all',
      back: origin.back,
    });
  });

  it('タブに残したものが、別のノート・別の版・別の節へのものなら、検索から来たとはしない', () => {
    for (const other of [
      { ...origin, id: 'another-note' },
      { ...origin, revision: 2 },
      { ...origin, heading: '原因' },
    ]) {
      expect(sectionLanding(link, note(4), other)).toEqual({
        kind: 'revised',
        from: 3,
        to: 4,
        heading: '装置idを4桁に戻す',
        text: '装置IDを4桁に戻す',
      });
    }
  });
});

describe('タブに残した検索の読み直し', () => {
  const origin: SearchOrigin = {
    id: ID,
    revision: 3,
    heading: '装置idを4桁に戻す',
    q: 'E104 先頭ゼロ',
    match: 'all',
    back: '/search?q=E104+%E5%85%88%E9%A0%AD%E3%82%BC%E3%83%AD&match=all',
  };

  it('残した形のものだけを読む。読めないものと、検索の画面でない戻り先は null', () => {
    expect(parseSearchOrigin(JSON.stringify(origin))).toEqual(origin);
    expect(parseSearchOrigin(null)).toBeNull();
    expect(parseSearchOrigin('{')).toBeNull();
    expect(parseSearchOrigin('null')).toBeNull();
    expect(parseSearchOrigin(JSON.stringify({ ...origin, revision: '3' }))).toBeNull();
    expect(parseSearchOrigin(JSON.stringify({ ...origin, q: undefined }))).toBeNull();
    expect(parseSearchOrigin(JSON.stringify({ ...origin, heading: undefined }))).toBeNull();
    expect(parseSearchOrigin(JSON.stringify({ ...origin, match: undefined }))).toBeNull();
    expect(parseSearchOrigin(JSON.stringify({ ...origin, match: 'any' }))).toBeNull();
    expect(
      parseSearchOrigin(JSON.stringify({ ...origin, back: 'https://evil.example/' })),
    ).toBeNull();
    expect(parseSearchOrigin(JSON.stringify({ ...origin, back: '/notes/n-2' }))).toBeNull();
  });
});

describe('版が違ったときの確かめ直し', () => {
  const result = (over: object = {}) => ({
    id: ID,
    revision: 4,
    heading: { depth: 2, text: '装置IDの桁を戻す', anchor: '装置idの桁を戻す' },
    ...over,
  });

  it('いま出している版で一致した節が決まれば、その節のアンカー', () => {
    expect(recheckedHeading(result(), 4)).toBe('装置idの桁を戻す');
  });

  it('もう一致しない、節が決まらない、さらに公開し直されて版が違うときは、どの節か分からない（null）', () => {
    expect(recheckedHeading(undefined, 4)).toBeNull();
    expect(recheckedHeading(result({ heading: undefined }), 4)).toBeNull();
    expect(recheckedHeading(result({ revision: 5 }), 4)).toBeNull();
  });
});
