import { type MessageFormatElement, parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { PUBLISH_LAG } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';
import ja from '../messages/ja.json';

type Tree = { [name: string]: string | Tree };

/** 文言を「画面.名前」の形に開く */
const flatten = (tree: Tree, prefix = ''): [string, string][] =>
  Object.entries(tree).flatMap(([name, value]) =>
    typeof value === 'string'
      ? [[prefix + name, value] as [string, string]]
      : flatten(value, `${prefix}${name}.`),
  );

/** 文言に差し込む値（{name}）と囲む印（<name>）の名前 */
const slots = (elements: MessageFormatElement[]): string[] =>
  elements.flatMap((element) => {
    switch (element.type) {
      case TYPE.literal:
      case TYPE.pound:
        return [];
      case TYPE.tag:
        return [`<${element.value}>`, ...slots(element.children)];
      case TYPE.select:
      case TYPE.plural:
        return [element.value, ...Object.values(element.options).flatMap((o) => slots(o.value))];
      default:
        return [element.value];
    }
  });

const slotsOf = (messages: Tree) =>
  Object.fromEntries(
    flatten(messages).map(([name, text]) => [name, [...new Set(slots(parse(text)))].sort()]),
  );

describe('画面の文言', () => {
  it('日本語と英語で、文言の名前と差し込む値がそろっている', () => {
    expect(slotsOf(en)).toEqual(slotsOf(ja));
  });

  it('日本語の文言で、コードと設計の用語の「版」を使わない（「バージョン」「変更履歴」と書く）', () => {
    expect(flatten(ja).filter(([, text]) => text.includes('版'))).toEqual([]);
  });

  // 正しい使い方もある言葉（探す・変える・やめる・許可する）と、「無題」「問題」に含まれる「題」は入れない。
  // 「版」と、使う場所を会社に限定する言葉は、前後のテストで見る
  it('日本語の文言で、wording スキルの用語の表にある使わない言葉を使わない', () => {
    const avoided =
      /記事|題名|書く画面|公開していない変更|もう一度読み込|読み直|絞る|フィードに流|掲載|オンにする|草|確かめ|ログインのコード|だれ|エディタ(?!ー)|ごみ箱/;
    expect(flatten(ja).filter(([, text]) => avoided.test(text))).toEqual([]);
  });

  it('使う場所を会社に限定する言い方をしない（「社内の全員」は「全員」と書く）', () => {
    expect(flatten(ja).filter(([, text]) => /社[内外員]|会社/.test(text))).toEqual([]);
    expect(
      flatten(en).filter(([, text]) => /\b(company|internal|work email)\b/i.test(text)),
    ).toEqual([]);
  });

  it('公開してから検索に出るまでの目安は、API の説明と同じ値を書く', () => {
    expect(ja.Search.none).toContain(`検索に出るまでは${PUBLISH_LAG}ほど`);
  });

  it('空の文言がなく、英語に日本語が残っていない', () => {
    expect([...flatten(ja), ...flatten(en)].filter(([, text]) => text.trim() === '')).toEqual([]);
    expect(
      flatten(en).filter(([, text]) => /[\p{scx=Hiragana}\p{scx=Katakana}\p{sc=Han}]/u.test(text)),
    ).toEqual([]);
  });
});
