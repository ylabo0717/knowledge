import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { attachmentFinder, type SearchAttachment } from './search.js';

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
