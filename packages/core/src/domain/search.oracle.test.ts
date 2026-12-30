import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { attachmentFinder, type SearchAttachment, searchEvidence } from './search.js';

const files = [
  { filename: '点検表.txt', text: '東棟の E104 と 給湯室' },
  { filename: 'E104 の表.pdf', text: 'E1045 だけ' },
  { filename: '空.txt', text: '' },
];
const terms = ['E104', 'e104', '給湯室', '点検', 'ない語'];
const calls = files.flatMap((_, file) => terms.map((term) => ({ file, term })));

/** 識別子の端を決める文字。見本の語と文字に出るものだけを見る */
const isIdentifier = (char: string | undefined) => char !== undefined && /[a-z0-9]/i.test(char);

/** 語の最初の位置を、頭から 1 文字ずつ比べて探す */
function firstAt(text: string, term: string, whole: boolean): number | null {
  const [t, w] = [text.toLowerCase(), term.toLowerCase()];
  for (let i = 0; i + w.length <= t.length; i++) {
    if (t.slice(i, i + w.length) !== w) continue;
    const bounded = !isIdentifier(t[i - 1]) && !isIdentifier(t[i + w.length]);
    if (whole && isIdentifier(w[0]) && !bounded) continue;
    return i;
  }
  return null;
}

oracleProperty({
  id: 'attachment-finder',
  owns: ['src/domain/search.ts#attachmentFinder', 'src/domain/search.ts#memoized'],
  law: {
    statement:
      '添付ファイルの中の語は、いくつのノートで何度尋ねても毎回同じ答えになり、ファイルの文字は、語の数より 1 回多くまでしか読まない。',
    authority: 'attachmentFinder のコメント、CLAUDE.md の「計算の手間に上限があること」',
    limits:
      'ファイル 3 つと語 5 つ。空白を含む語と、語の境目の細かい決まりは search.test.ts で確かめる。',
  },
  // 2 つの問いの組をすべて試し、間に同じ問いを挟む
  histories: [true, false].flatMap((whole) =>
    calls.flatMap((a) => calls.map((b) => ({ whole, asked: [a, b, a, b] }))),
  ),
  label: ({ whole, asked }) => `${whole} ${asked.map((a) => a.file + a.term).join(' ')}`,
  model: ({ whole, asked }) => ({
    answers: asked.map(({ file, term }) => {
      const { filename, text } = files[file] ?? { filename: '', text: '' };
      const at = firstAt(text, term, whole);
      const inName = firstAt(filename, term, whole) !== null;
      return [at !== null || inName, at, inName];
    }),
    // 名前か文字にあるかはファイルごとに 1 度、位置はファイルと語の組ごとに 1 度
    reads:
      new Set(asked.map(({ file }) => file)).size +
      new Set(asked.map(({ file, term }) => file + term)).size,
  }),
  driver: ({ whole, asked }, observe) => {
    let reads = 0;
    const attachments = files.map(
      ({ filename, text }, i): SearchAttachment => ({
        attachmentId: `f-${i}`,
        filename,
        get text() {
          reads++;
          return text;
        },
      }),
    );
    try {
      const finder = attachmentFinder(whole);
      const answers = asked.map(({ file, term }) => {
        const attachment = attachments[file];
        if (attachment === undefined) throw new Error('見本にないファイル');
        return [
          finder.has(attachment, term),
          finder.indexOf(attachment, term),
          finder.inName(attachment, term),
        ];
      });
      observe('答え', { answers, reads });
    } catch (error) {
      observe('答え', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('答え', '読むのは 1 度だけ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '尋ねるたびに読み直す',
      history: { enumerated: 'true 0E104 0E104 0E104 0E104' },
      law: '読むのは 1 度だけ',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as { reads: number }), reads: 8 } })),
    },
  ],
});

/** 画面に出ない文字の長さ。40,000 は必ず先まで読み、60,000 は同じ行だけを読み、120,000 はその途中で読むのをやめる長さ */
const HIDDEN = [0, 40_000, 60_000, 120_000];
/** 一致した行の外側の文字。空白だけのもの、同じ行の文字、となりの行の文字 */
const BEFORES = ['', '\n', ' \n\n', '遠い文', '遠い文\n'];
const AFTERS = ['', '\n', '\n\n ', '遠い文', '\n遠い文'];
const hidden = (length: number) => (length === 0 ? ' ' : ` ![](/${'a'.repeat(length)}) `);

oracleProperty({
  id: 'excerpt-ends',
  owns: ['src/domain/search.ts#excerptAt'],
  law: {
    statement:
      '抜粋は、作る範囲の画面に出る文字を並べる。読むのをやめた側に、空白のほかの文字が残っていれば「…」を付ける。残ったのが空白だけなら付けない。節に散ったときは、一致した行だけで作り、となりの行があっても「…」を付けない。',
    authority: 'excerptAt と STRIP_REACH_MAX のコメント',
    limits:
      '短い文字だけの本文と、読む長さの上限から離れた長さ。160 文字を超える抜粋の切り方と、上限のちょうどの位置は search.test.ts で確かめる。',
  },
  // 前と後ろは別々に決まるので、片側をすべて試すあいだ、反対側は代表の 2 つだけにする
  histories: [false, true].flatMap((sections) =>
    HIDDEN.flatMap((length) => [
      ...BEFORES.flatMap((before) => [
        { sections, before, after: '', front: length, back: 0 },
        { sections, before, after: '\n遠い文', front: length, back: 60_000 },
      ]),
      ...AFTERS.flatMap((after) => [
        { sections, before: '', after, front: 0, back: length },
        { sections, before: '遠い文\n', after, front: 60_000, back: length },
      ]),
    ]),
  ),
  label: (scene) => JSON.stringify(Object.values(scene)),
  model: ({ sections, before, after, front, back }) => {
    const nearBefore = sections ? (before.split('\n').at(-1) ?? '') : before;
    const nearAfter = sections ? (after.split('\n')[0] ?? '') : after;
    const side = (text: string, length: number) => {
      const shown = text.trim();
      if (length === 120_000) return '…';
      return length === 60_000 && shown !== '' && text.includes('\n') ? '…' : shown;
    };
    const head = side(nearBefore, front);
    const tail = side(nearAfter, back);
    return `${head}${head === '' || head === '…' ? '' : ' '}E104${tail === '' || tail === '…' ? '' : ' '}${tail}`;
  },
  driver: ({ sections, before, after, front, back }, observe) => {
    const line = `${before}${hidden(front)}E104${hidden(back)}${after}`;
    const other = '\n\n## 表\n\nE105';
    const body = sections ? line + other : line;
    const headings = sections
      ? [{ depth: 2, text: '表', anchor: '表', offset: line.length + 2 }]
      : [];
    try {
      const evidence = searchEvidence(
        { title: '', body, headings },
        sections ? ['E104', 'E105'] : ['E104'],
      );
      observe(
        '抜粋',
        evidence.matchedIn === 'sections'
          ? evidence.excerpts[0]
          : 'excerpt' in evidence
            ? evidence.excerpt
            : evidence.matchedIn,
      );
    } catch (error) {
      observe('抜粋', `例外: ${String(error)}`);
    }
  },
  check: (_, trace, expected) =>
    differs('抜粋', '読まなかった側にだけ「…」を付ける', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '空白だけを読まなかったのに「…」を付ける',
      history: { enumerated: '[false,"","\\n",0,60000]' },
      law: '読まなかった側にだけ「…」を付ける',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: `${String(o.value)}…` })),
    },
  ],
});
