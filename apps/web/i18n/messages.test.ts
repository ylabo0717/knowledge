import { readFileSync } from 'node:fs';
import { type MessageFormatElement, parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { PUBLISH_LAG } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { AVOIDED_WORDS, JUDGED_BY_PEOPLE } from '../lib/testing/avoided-words';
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

  it('日本語の文言で、使わない言葉を使わない', () => {
    expect(flatten(ja).filter(([, text]) => AVOIDED_WORDS.test(text))).toEqual([]);
  });

  it('wording スキルの用語の表の「使わない言葉」は、どれも検査で落とすか、人が見ると決めてある', () => {
    const skill = readFileSync(
      new URL('../../../.claude/skills/wording/SKILL.md', import.meta.url),
      'utf8',
    );
    const [, table = ''] = skill.split('| 使う言葉 ');
    const words = table
      .split('\n\n')[0]
      ?.split('\n')
      .slice(2)
      .flatMap(
        (row) =>
          row
            .split('|')[2]
            ?.trim()
            .split(/[、・]/) ?? [],
      );
    expect(words).toContain('記事');
    expect(
      words?.filter((word) => !AVOIDED_WORDS.test(word) && !JUDGED_BY_PEOPLE.has(word)),
    ).toEqual([]);
  });

  it('英語の文言で、使う場所を会社に限定する言い方をしない', () => {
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
