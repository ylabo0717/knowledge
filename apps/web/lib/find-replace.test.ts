// @vitest-environment jsdom
import { history, undo } from '@codemirror/commands';
import { closeSearchPanel, findNext } from '@codemirror/search';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import {
  type FindHost,
  findReplace,
  findStatus,
  openFind,
  replaceAllMatches,
  replacementPlan,
  setReplacement,
  typeSearch,
} from './find-replace';

let host: FindHost | null = null;
let view: EditorView;

/** 「«」「»」で選択を書いた本文のエディターを作り、検索の欄を開く */
function openIn(input: string) {
  const doc = input.replace(/[«»]/g, '');
  const from = Math.max(0, input.indexOf('«'));
  const to = Math.max(from, input.indexOf('»') - 1);
  view = new EditorView({
    parent: document.body,
    doc,
    selection: EditorSelection.single(from, to),
    extensions: [history(), findReplace((next) => (host = next), wordsIn('BodyEditor'))],
  });
  openFind(view);
}
const selected = () => {
  const { from, to } = view.state.selection.main;
  return { from, text: view.state.sliceDoc(from, to) };
};
const status = () => findStatus(view.state);

beforeEach(() => {
  // jsdom は文字の位置を測れない
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
});
afterEach(() => {
  view.destroy();
  host = null;
});

describe('検索の言葉', () => {
  it('打つと、カーソルから先の初めの一致を選び、何件目かを数える', () => {
    openIn('猫と犬\n«»猫と鳥\n猫');
    typeSearch(view, '猫');
    expect(selected()).toEqual({ from: 4, text: '猫' });
    expect(status()).toEqual({ kind: 'found', current: 2, total: 3, more: false });
  });

  it('カーソルから先になければ、先頭に戻って探す', () => {
    openIn('猫と犬\n鳥«»');
    typeSearch(view, '猫');
    expect(selected()).toEqual({ from: 0, text: '猫' });
  });

  it('打ち足しても、いまの一致がまだ合っていれば動かない', () => {
    openIn('«»手順と手引き\n手引き');
    typeSearch(view, '手');
    findNext(view);
    typeSearch(view, '手引き');
    expect(selected()).toEqual({ from: 3, text: '手引き' });
    expect(status()).toMatchObject({ current: 1, total: 2 });
  });

  it('大文字と小文字は区別しない', () => {
    openIn('«»API と api と Api');
    typeSearch(view, 'aPi');
    expect(status()).toMatchObject({ total: 3 });
  });

  it.each([
    ['a.c', 'abc a.c', 1],
    ['(', '((', 2],
    ['\\n', '1 行目\n\\n と書く', 1],
  ])('%j を正規表現やエスケープとして読まず、書いたとおりに探す', (search, doc, total) => {
    openIn(doc);
    typeSearch(view, search);
    expect(status()).toMatchObject({ total });
  });

  it.each([
    ['は', 'ばら ぱら'],
    ['か', '学校がある'],
    ['ハ', 'バックアップ'],
    ['ハ', 'ﾊﾞｯｸｱｯﾌﾟ'],
    ['ハ', 'ハ\u3099ック'],
    ['e', 'e\u0301'],
  ])('「%s」は、濁点や半濁点の付いた文字（%s）に当たらない', (search, doc) => {
    openIn(doc);
    typeSearch(view, search);
    expect(status()).toEqual({ kind: 'none' });
  });

  it('一致がなければ「なし」、言葉が空なら何も数えない', () => {
    openIn('猫');
    typeSearch(view, '犬');
    expect(status()).toEqual({ kind: 'none' });
    typeSearch(view, '');
    expect(status()).toEqual({ kind: 'empty' });
  });

  it('1000 件を超えたら、数えるのをやめて「以上」とする', () => {
    openIn('猫'.repeat(1001));
    typeSearch(view, '猫');
    expect(status()).toEqual({ kind: 'found', current: 1, total: 1000, more: true });
  });

  it('ちょうど 1000 件なら「以上」にしない', () => {
    openIn('猫'.repeat(1000));
    typeSearch(view, '猫');
    expect(status()).toMatchObject({ total: 1000, more: false });
  });

  it('本文を変えると数え直し、一致を選んでいなければ何件目かは言わない', () => {
    openIn('猫 犬');
    typeSearch(view, '猫');
    view.dispatch({ changes: { from: 0, insert: '猫' }, selection: { anchor: 1 } });
    expect(status()).toEqual({ kind: 'found', current: null, total: 2, more: false });
  });
});

describe('検索の欄を開く', () => {
  it('選んでいる文字を、最初の検索の言葉にする', () => {
    openIn('猫と犬\n«猫»');
    expect(status()).toMatchObject({ current: 2, total: 2 });
  });

  it('選んだ文字も、濁点や半濁点の付いた文字に当たらない', () => {
    openIn('«は»とば');
    expect(status()).toMatchObject({ current: 1, total: 1 });
  });

  it('2 行以上を選んでいたら言葉にしない', () => {
    openIn('«猫\n犬»');
    expect(status()).toEqual({ kind: 'empty' });
  });

  it('開き直すと、前の検索の言葉と置換する文字が残っている', () => {
    openIn('猫と犬');
    typeSearch(view, '猫');
    setReplacement(view, '鳥');
    closeSearchPanel(view);
    expect(host).toBeNull();
    view.dispatch({ selection: EditorSelection.single(2, 3) });
    openFind(view);
    expect(status()).toMatchObject({ current: 1, total: 1 });
    replaceAllMatches(view, replacementPlan(view.state));
    expect(view.state.doc.toString()).toBe('猫と鳥');
  });
});

describe('一括置換', () => {
  it('すべての一致を置き換えて件数を知らせ、1 回の取り消しで戻る', () => {
    openIn('猫猫と犬\n猫');
    typeSearch(view, '猫');
    setReplacement(view, '$& \\n');
    replaceAllMatches(view, replacementPlan(view.state));
    expect(view.state.doc.toString()).toBe('$& \\n$& \\nと犬\n$& \\n');
    expect(status()).toEqual({ kind: 'replaced', count: 3, remaining: false });
    undo(view);
    expect(view.state.doc.toString()).toBe('猫猫と犬\n猫');
    expect(status()).toMatchObject({ kind: 'found', total: 3 });
  });

  it.each([
    ['1', '9', '手順① 1 １ ¹', '手順① 9 9 ¹'],
    ['m2', '平米', 'm² と m2', 'm² と 平米'],
    ['キロ', 'k', '㌔ キロ ｷﾛ', '㌔ k k'],
    ['ガイド', '案内', 'ガイド ｶﾞｲﾄﾞ カ\u3099イト\u3099', '案内 案内 案内'],
    ['葛', '藤', '葛\u{E0100}と葛', '藤\u{E0100}と藤'],
  ])(
    '「%s」を「%s」にすると、全角と半角の違いだけの文字も替え、別の文字は替えない',
    (search, replace, doc, replaced) => {
      openIn(doc);
      typeSearch(view, search);
      setReplacement(view, replace);
      replaceAllMatches(view, replacementPlan(view.state));
      expect(view.state.doc.toString()).toBe(replaced);
    },
  );

  it('数える上限を超えた分も置き換え、その件数を言う', () => {
    openIn('猫'.repeat(1500));
    typeSearch(view, '猫');
    replaceAllMatches(view, replacementPlan(view.state));
    expect(view.state.doc.length).toBe(0);
    expect(status()).toEqual({ kind: 'replaced', count: 1500, remaining: false });
  });
});
