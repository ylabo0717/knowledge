import type { BodyText, ShownPart, TextBlock } from '../domain/suggestion.js';

/** 1 行が 1 つの見出しか段落の本文の読み取り。` か # のある行は、文字のままでは出ないことにする（本物は packages/adapters の例で確かめる） */
export function textOf(body: string): BodyText {
  const blocks: TextBlock[] = [];
  const shown: ShownPart[] = [];
  let heading: string | null = null;
  let start = 0;
  for (const line of body.split('\n')) {
    const range = { start, end: start + line.replace(/\r$/, '').length };
    start += line.length + 1;
    const plain = /[`#]/.test(line) ? [] : [range];
    if (line.startsWith('# ')) heading = body.slice(range.start + 2, range.end);
    else if (range.start < range.end) blocks.push({ heading, range, plain });
    shown.push(plain[0] ?? body.slice(range.start, range.end).replace(/^# |`/g, ''));
  }
  return { blocks, shown };
}
