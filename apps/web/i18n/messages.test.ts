import { globSync, readFileSync } from 'node:fs';
import { type MessageFormatElement, parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { PUBLISH_LAG } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { AVOIDED_WORDS, JUDGED_BY_PEOPLE } from '../lib/testing/avoided-words';
import { flatten, type Messages } from '../lib/testing/message-texts';
import en from '../messages/en.json';
import globalError from '../messages/global-error.json';
import ja from '../messages/ja.json';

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

const slotsOf = (messages: Messages) =>
  Object.fromEntries(
    flatten(messages).map(([name, text]) => [name, [...new Set(slots(parse(text)))].sort()]),
  );

/**
 * 差し込む値のある文言を、値を渡さずに引いている所。型は値の渡し忘れを見つけず、画面には「{zone}」のような印がそのまま出る。
 * 名前を書き下した呼び出しだけを見る。組み立てる名前（`group.${key}`）は、どの文言を引くかがここでは決まらない
 */
function missingValues(source: string, slotsByName: Record<string, string[]>): string[] {
  const calls = source.matchAll(
    /(\w+)(?: = (?:await )?(?:use|get)Translations\(|: Words<)'(\w+)'/g,
  );
  return [...calls].flatMap(([, call, space]) =>
    [...source.matchAll(new RegExp(`\\b${call}\\('([\\w.]+)'\\)`, 'g'))]
      .map(([, key]) => `${space}.${key}`)
      .filter((name) => (slotsByName[name] ?? []).length > 0),
  );
}

describe('画面の文言', () => {
  it('差し込む値のある文言には、引くときに値を渡す', () => {
    const slotsByName = { 'A.plain': [], 'A.day': ['zone'] };
    const source = (used: string) => `const t = useTranslations('A');\n${used}`;
    expect(missingValues(source("t('day')"), slotsByName)).toEqual(['A.day']);
    expect(missingValues(source("t('plain'); t('day', { zone })"), slotsByName)).toEqual([]);

    const web = new URL('..', import.meta.url);
    const found = globSync('{app,components,lib}/**/*.{ts,tsx}', { cwd: web })
      .filter((file) => !file.includes('.test.'))
      .flatMap((file) =>
        missingValues(readFileSync(new URL(file, web), 'utf8'), slotsOf(ja)).map(
          (name) => `${file}: ${name}`,
        ),
      );
    expect(found).toEqual([]);
  });

  it('日本語と英語で、文言の名前と差し込む値がそろっている', () => {
    expect(slotsOf(en)).toEqual(slotsOf(ja));
  });

  it('画面全体が落ちたときの文言（global-error.json）は、ErrorPage の写しにする', () => {
    expect(globalError).toEqual({ ja: ja.ErrorPage, en: en.ErrorPage });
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
      flatten(en).filter(([, text]) => /\b(company|internal|work email|employees?)\b/i.test(text)),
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
