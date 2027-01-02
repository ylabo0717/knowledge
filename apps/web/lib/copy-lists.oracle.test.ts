// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { copiedLists } from './copy-lists';

/** 入れ子・番号の下の入れ子・済みと未済・段落で始まる項目・文字のない親の項目がある本文 */
const html = `<div class="note-body"><p>はじめに</p>
<ul><li>議題<ol start="3"><li>売上<ul><li>会場</li></ul></li>
<li>課題</li></ol></li>
<li><input type="checkbox" checked="">予約<ul><li><input type="checkbox">案内</li></ul></li>
<li><p><input type="checkbox" checked="">段落</p></li>
<li>
<ul><li>入れ子</li></ul></li></ul>
<p>おわり</p></div>`;
/** 本文に出てくる順の語と、それぞれの段・記号 */
const words: { word: string; indent: number; mark: string; parent?: string }[] = [
  { word: 'はじめに', indent: 0, mark: '' },
  { word: '議題', indent: 0, mark: '- ' },
  { word: '売上', indent: 2, mark: '3. ' },
  { word: '会場', indent: 5, mark: '- ' },
  { word: '課題', indent: 2, mark: '4. ' },
  { word: '予約', indent: 0, mark: '- [x] ' },
  { word: '案内', indent: 2, mark: '- [ ] ' },
  { word: '段落', indent: 0, mark: '- [x] ' },
  // 文字のない親は、記号だけの行になる
  { word: '入れ子', indent: 2, mark: '- ', parent: '-' },
  { word: 'おわり', indent: 0, mark: '' },
];

oracleProperty({
  id: 'copied-list-marks',
  owns: ['lib/copy-lists.ts#copiedLists'],
  law: {
    statement:
      '項目を 2 つ以上、頭から選んで写すと、文字だけの中身に、段に応じた空きと、記号・番号・済みと未済が残る。途中からの項目と、頭だけ触れた項目には付けない。選んだ文字は変えず、本文にも跡を残さない。項目が 1 つまでなら、ブラウザーの写し方に任せる',
    authority: 'issue #551 の完了条件',
    limits:
      '入れ子 3 段・10 語の本文で、始まりと終わりの語のすべての組と、語の頭・途中・終わりの選び方',
  },
  histories: words.flatMap((_, from) =>
    words.flatMap((_, to) =>
      [0, 1].flatMap((skip) =>
        to < from
          ? []
          : ['語の終わりまで', ...(to > from ? ['語の頭まで'] : [])].map((end) => ({
              from,
              to,
              skip,
              end,
            })),
      ),
    ),
  ),
  label: ({ from, to, skip, end }) =>
    `${words[from]?.word}${skip ? 'の途中' : ''}から${words[to]?.word}${end}`,
  model: ({ from, to, skip, end }) => {
    const last = end === '語の頭まで' ? to - 1 : to;
    const picked = words.slice(from, last + 1).map((one, index) => ({
      ...one,
      word: index === 0 ? one.word.slice(skip) : one.word,
      mark: index === 0 && skip ? '' : one.mark,
    }));
    const marked = picked.filter(({ mark }) => mark);
    if (marked.length < 2) return 'ブラウザーに任せる';
    const least = Math.min(...marked.map(({ indent, parent }) => (parent ? 0 : indent)));
    return picked.flatMap(({ word, mark, indent, parent }) =>
      mark ? [...(parent ? [parent] : []), ' '.repeat(indent - least) + mark + word] : [word],
    );
  },
  driver: ({ from, to, skip, end }, observe) => {
    try {
      document.body.innerHTML = html;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const texts: Text[] = [];
      while (walker.nextNode())
        if (walker.currentNode.textContent?.trim()) texts.push(walker.currentNode as Text);
      const [first, last] = [texts[from], texts[to]];
      const selection = document.getSelection();
      if (!first || !last || !selection) throw new Error('選べない');
      selection.setBaseAndExtent(first, skip, last, end === '語の頭まで' ? 0 : last.length);
      const copied = copiedLists(selection);
      // jsdom は項目の間で改行しないので、選んだ語の前で分ける
      observe(
        '文字',
        copied === null
          ? 'ブラウザーに任せる'
          : copied.text
              .replace(/(?<=[^\s])(?= *(?:- |\d\. ))/gu, '\n')
              .split('\n')
              .filter((line) => line.trim()),
      );
      observe('本文', document.body.innerHTML === html);
    } catch (error) {
      observe('文字', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs(
      '文字',
      '段と記号が残る',
      trace.find((o) => o.checkpoint === '文字')?.value,
      expected,
    ) ??
    differs('本文', '跡を残さない', trace.find((o) => o.checkpoint === '本文')?.value, true) ??
    pass,
  calibrations: [
    {
      name: '済みの項目を未済と写す',
      history: { enumerated: '議題からおわり語の終わりまで' },
      law: '段と記号が残る',
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === '文字'
            ? { ...o, value: (o.value as string[]).map((line) => line.replace('[x]', '[ ]')) }
            : o,
        ),
    },
    {
      name: '記号を本文に残す',
      history: { enumerated: '議題からおわり語の終わりまで' },
      law: '跡を残さない',
      corrupt: (trace) => trace.map((o) => (o.checkpoint === '本文' ? { ...o, value: false } : o)),
    },
  ],
});
