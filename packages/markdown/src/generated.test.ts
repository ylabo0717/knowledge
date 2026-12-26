import { describe, expect, it } from 'vitest';
import { renderNote } from './index.ts';

/**
 * 記法を無作為に組み合わせた本文での検査。人が思いつかない並び（記法のすぐ後ろの改行、囲みの中の囲みなど）で、変換が失敗したり
 * 文字が消えたりしないかを見る。種を固定しているので、入力は毎回同じ。
 * 変換を変えたときは、SEEDS を一時的に増やして（1000 で約 20 秒）、手元で多く走らせるとよい
 */
const SEEDS = 100;

/** 種から決まる乱数（mulberry32）。0 以上 count 未満の整数を返す */
function randomOf(seed: number): (count: number) => number {
  let state = seed;
  return (count) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * count);
  };
}

/** 種から本文を作る。words は、本文に書いた目印の語。どれも画面に出るはずのもの */
function bodyOf(seed: number): { markdown: string; words: string[] } {
  const random = randomOf(seed);
  const pick = <T>(items: readonly T[]): T => items[random(items.length)] as T;
  const words: string[] = [];
  const word = () => {
    const made = `語${words.length}終`;
    words.push(made);
    return made;
  };
  const inline: readonly (() => string)[] = [
    word,
    word,
    () => `**${word()}**`,
    () => `*${word()}*`,
    () => `~~${word()}~~`,
    () => `**「${word()}」**`,
    () => `*${word()} **${word()}***`,
    () => `\`${word()}\``,
    () => `[${word()}](https://example.com/a?b=1&c=2)`,
    () => `[${word()}](javascript:alert(1))`,
    () => `<b>${word()}</b>`,
    () => `T<${word()}>`,
    () => `<a href="data:text/html,x" onclick="x()">${word()}</a>`,
    () => `<script>${word()}</script>`,
    () => '![図](https://example.com/i.png)',
    () => '<img src=x onerror=alert(1)>',
    () => '<!-- 注 -->',
    () => '$a_1^2$',
    () => 'https://example.com/あ',
    () => '[[ない題]]',
    () => '#1',
    () => '@someone',
    () => ':smile:',
    () => '<br>',
    () => '\\*',
    () => '&lt;',
    () => '👨‍👩‍👧',
  ];
  const line = (joints: readonly string[]) => {
    let text = pick(inline)();
    for (let count = random(5); count > 0; count--) text += pick(joints) + pick(inline)();
    return text;
  };
  const paragraph = () => line(['', ' ', '、', '\n', '\n', '  \n']);
  const single = () => line(['', ' ', '、']);
  const block = (depth: number): string => {
    const inner = () => (depth > 2 ? paragraph() : blocks(1 + random(2), depth + 1));
    const nested = (first: string, rest: string) => first + inner().replaceAll('\n', `\n${rest}`);
    return pick<() => string>([
      paragraph,
      paragraph,
      () => `${'#'.repeat(1 + random(6))} ${single()}`,
      () => nested('> ', '> '),
      () => nested('- ', '  '),
      () => nested('1. ', '   '),
      () => `- [ ] ${single()}\n- [x] ${single()}`,
      () => `| ${word()} | b |\n| --- | :-: |\n| ${single()} | ${word()} |`,
      () => `\`\`\`${pick(['js', '', 'unknown<x>', 'ts:src/a.ts'])}\n${word()}\n\`\`\``,
      () => `:::${pick(['message', 'message alert', 'details 題'])}\n${inner()}\n:::`,
      () => `<div>\n${inner()}\n</div>`,
      () => `![図](https://example.com/i.png)\n*${word()}*`,
      () => `$$\n${pick(['x^2', '\\frac{', '\\href{javascript:alert(1)}{x}'])}\n$$`,
      () => '---',
    ])();
  };
  const blocks = (count: number, depth: number): string =>
    Array.from({ length: count }, () => block(depth)).join(pick(['\n\n', '\n\n', '\n']));
  return { markdown: blocks(1 + random(5), 0), words };
}

/** 変換した HTML の要素。文字の < は &#x3C; になっているので、< で始まるところは要素だけ */
const TAG = /<([a-z][\w-]*)([^>"]*(?:"[^"]*"[^>"]*)*)>/gi;
const ATTRIBUTE = /([\w:-]+)(?:="([^"]*)")?/g;

/** スクリプトを動かせる要素と属性 */
const unsafeIn = (html: string): string[] =>
  [...html.matchAll(TAG)].flatMap(([tag, name = '', attributes = '']) =>
    /^(script|iframe|object|embed|style|form|base|link|meta)$/i.test(name) ||
    [...attributes.matchAll(ATTRIBUTE)].some(
      ([, key = '', value = '']) =>
        /^on/i.test(key) ||
        (/^(href|src|xlink:href|action)$/i.test(key) &&
          /^\s*(javascript|vbscript|data):/i.test(value)),
    )
      ? [tag]
      : [],
  );

const textOf = (html: string) => html.replace(TAG, '').replace(/<\/[^>]+>/g, '');

describe('記法を無作為に組み合わせた本文', () => {
  const bodies = Array.from({ length: SEEDS }, (_, seed) => ({ seed, ...bodyOf(seed) }));

  it('書いた語が消えず、スクリプトを動かせるものが出ない', async () => {
    const problems: unknown[] = [];
    for (const { seed, markdown, words } of bodies) {
      try {
        const { html } = await renderNote(markdown);
        const text = textOf(html);
        const lost = words.filter((word) => !text.includes(word));
        const unsafe = unsafeIn(html);
        if (lost.length > 0 || unsafe.length > 0) problems.push({ seed, markdown, lost, unsafe });
      } catch (error) {
        problems.push({ seed, markdown, error: String(error) });
      }
    }
    expect(problems).toEqual([]);
  });

  it('改行が CRLF でも LF でも、同じ HTML になる', async () => {
    const problems: unknown[] = [];
    for (const { seed, markdown } of bodies) {
      const [lf, crlf] = await Promise.all([
        renderNote(markdown),
        renderNote(markdown.replaceAll('\n', '\r\n')),
      ]);
      if (lf.html !== crlf.html.replaceAll('\r\n', '\n')) problems.push({ seed, markdown });
    }
    expect(problems).toEqual([]);
  });
});
