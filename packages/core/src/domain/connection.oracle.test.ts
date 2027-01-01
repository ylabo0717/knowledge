import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { connectionReasonsFrom, errorCodeKeysIn } from './connection.js';

/** 言及の書き方。shown は、その行が読む画面に出るときの文字 */
interface Style {
  write: (text: string) => string;
  shown: (text: string) => string;
  /** この行が見出しか */
  isHeading?: true;
}

interface Line {
  text: string;
  /** styles の番号 */
  style: number;
}

/** 起点と候補の番号ごとのタグ。大文字と小文字だけが違うものは同じタグで、起点の表記を返す */
const SOURCE_TAGS = ['運用', 'ImgConv'];
const TARGET_TAGS = [['imgconv', '画像', '運用'], [], ['通信']];
const SHARED_TAGS = [['運用', 'ImgConv'], [], []];

interface Input {
  name: string;
  source: Line[];
  /** 候補のノート。並べた順に確かめる */
  targets: { title: string; lines: Line[] }[];
}

const CODES = ['ERR_1', 'ERR_2', 'ERR_3'];
const TITLE = '再実行の手順';
/** 消える記号と長さを変え、起点と候補の読み取りを取り違えると、文字がずれるようにする */
const styles: Style[] = [
  { write: (t) => `前 **${t}** 後`, shown: (t) => `前 ${t} 後` },
  { write: (t) => `- [ ] [${t}](https://example.com/a) を見る`, shown: (t) => `${t} を見る` },
  { write: (t) => `# ${t} の対処`, shown: (t) => `${t} の対処`, isHeading: true },
];
const lines = (texts: string[], from: number): Line[] =>
  texts.map((text, i) => ({ text, style: (from + i) % styles.length }));

const orders = [CODES, CODES.toReversed(), CODES.slice(1), []];
const targets = orders.flatMap((codes) =>
  styles.flatMap((_, from) =>
    // 題への言及・題にだけあるコード・どちらもない題
    [TITLE, 'ERR_1 の題', 'ほかの題'].map((title) => ({ title, lines: lines(codes, from) })),
  ),
);
const histories: Input[] = orders.slice(0, 3).flatMap((codes) =>
  styles.flatMap((_, from) =>
    targets.map((target, i) => ({
      name: `起点 ${codes.join('・')}（書き方 ${from}）と候補 ${i}`,
      source: lines([...codes, `「${TITLE}」`], from),
      targets: [target, targets[(i + 7) % targets.length] ?? target, target],
    })),
  ),
);

const styleOf = ({ style }: Line) => styles[style] as Style;
const bodyOf = (list: readonly Line[]) =>
  list.map((line) => styleOf(line).write(line.text)).join('\n\n');
const published = (id: string, list: readonly Line[], tags: string[] = []) => {
  let offset = 0;
  const headings = list.flatMap((line, i) => {
    const { write, isHeading } = styleOf(line);
    const at = offset;
    offset += write(line.text).length + 2;
    return isHeading ? [{ depth: 1, text: `${id} ${i}`, anchor: `${id}-${i}`, offset: at }] : [];
  });
  return { id, revision: 7, body: bodyOf(list), headings, tags };
};

/** 書いた行の並びから、本文を読まずに決める根拠 */
const evidenceOf = (id: string, list: readonly Line[], text: string) => {
  const at = list.findIndex((line) => line.text === text);
  const line = list[at];
  if (line === undefined) return null;
  const heading = list.slice(0, at + 1).findLastIndex((l) => styleOf(l).isHeading);
  return {
    noteId: id,
    revision: 7,
    heading: heading === -1 ? null : { text: `${id} ${heading}`, anchor: `${id}-${heading}` },
    text: styleOf(line).shown(line.text),
  };
};

function model({ source, targets: candidates }: Input) {
  const codes = source.filter(({ text }) => CODES.includes(text));
  return candidates.map(({ title, lines: target }, i) => [
    ...(title === TITLE
      ? [
          {
            kind: 'title_mention',
            sameTitle: i === 1,
            evidence: evidenceOf('source', source, `「${TITLE}」`),
          },
        ]
      : []),
    ...codes
      .filter(({ text }) => title.startsWith(text) || target.some((line) => line.text === text))
      .map(({ text }) => ({
        kind: 'same_identifier',
        identifier: text,
        evidence: evidenceOf('source', source, text),
        targetEvidence: evidenceOf(`target-${i}`, target, text),
        sharedTags: SHARED_TAGS[i],
      })),
  ]);
}

oracleProperty({
  id: 'connection-evidence',
  owns: [
    'src/domain/connection.ts#connectionReasonsFrom',
    'src/domain/connection.ts#evidenceAt',
    'src/domain/connection.ts#sharedTagsOf',
  ],
  law: {
    statement:
      'いくつの候補とコードを続けて確かめても、理由は候補ごとに、題への言及、起点に出た順のコードの順に並び、根拠は、それを書いたノートのその行の、画面に出る文字と見出しになる。コードの理由には、両方のノートに付いているタグを、起点の表記と順で添える。',
    authority: 'connectionReasonsFrom のコメント、connection.test.ts',
    limits: `起点の言及 4 つまでと候補 3 件、行の書き方 ${styles.length} 通り。長い行の切り方は search.test.ts で確かめる。`,
  },
  histories,
  label: (input) => input.name,
  model,
  driver: ({ source, targets: candidates }, observe) => {
    try {
      const from = published('source', source, SOURCE_TAGS);
      const reasonsFor = connectionReasonsFrom(from, {
        titles: new Map([[TITLE, from.body.indexOf(`「${TITLE}」`)]]),
        codes: source.flatMap(({ text }) =>
          CODES.includes(text) ? [{ text, at: from.body.indexOf(text) }] : [],
        ),
        codesOmitted: false,
      });
      observe(
        '理由',
        candidates.map(({ title, lines: target }, i) =>
          reasonsFor({ ...published(`target-${i}`, target, TARGET_TAGS[i]), title }, i === 1),
        ),
      );
    } catch (error) {
      observe('理由', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('理由', 'reasons', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '1 件目の候補の理由を 2 件目に使い回す',
      history: { enumerated: 0 },
      law: 'reasons',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => {
          if (!Array.isArray(value)) throw new Error('理由が配列ではない');
          return { checkpoint, value: [value[0], value[0], ...value.slice(2)] };
        }),
    },
  ],
});

/** 題と本文に書く 1 か所。keys は、索引に入れるはずのコード */
const pieces = [
  { text: 'err_1 が出る', keys: ['ERR_1'] },
  { text: 'ERR_1 と ERR_2。', keys: ['ERR_1', 'ERR_2'] },
  { text: '`Err_2`', keys: ['ERR_2'] },
  { text: `ERR_${'9'.repeat(64)}`, keys: [`ERR_${'9'.repeat(64)}`] },
  // 識別子の途中と、長すぎるもの
  { text: 'XERR_1 ERR_1A a.ERR_2 ERR_2-1', keys: [] },
  { text: `ERR_${'9'.repeat(65)}`, keys: [] },
  { text: '本文', keys: [] },
];
/** 本文では読む画面に出ない書き方。題では、書いたまま見える */
const hiddenPieces = [
  { text: '[手順](https://example.com/ERR_1)', keys: ['ERR_1'] },
  { text: '<!-- ERR_2 -->', keys: ['ERR_2'] },
];
const keysHistories = [...pieces, ...hiddenPieces].flatMap((title) =>
  [...pieces, ...hiddenPieces].flatMap((first) =>
    [...pieces, ...hiddenPieces].map((second) => ({ title, body: [first, second] })),
  ),
);

oracleProperty({
  id: 'connection-error-code-keys',
  owns: ['src/domain/connection.ts#errorCodeKeysIn'],
  law: {
    statement:
      '題と本文に何を書いても、索引に入れる鍵は、題にあるコードと、本文の読む画面に出るコードを、大文字にそろえて重ねずに並べたものだけになる。',
    authority:
      'errorCodeKeysIn のコメント、connection.test.ts（読む画面に出ないコードは言及に数えない）',
    limits: '本文は 2 段落。読む画面に出ない書き方の種類は markup のテストで確かめる。',
  },
  histories: keysHistories,
  label: ({ title, body }) => `${title.text} / ${body.map((p) => p.text).join(' / ')}`,
  model: ({ title, body }) =>
    [
      ...new Set([
        ...title.keys,
        ...body.filter((piece) => !hiddenPieces.includes(piece)).flatMap((piece) => piece.keys),
      ]),
    ].toSorted(),
  driver: ({ title, body }, observe) => {
    try {
      const keys = errorCodeKeysIn({
        title: title.text,
        body: body.map((piece) => piece.text).join('\n\n'),
      });
      observe('鍵', keys.toSorted());
    } catch (error) {
      observe('鍵', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('鍵', 'keys', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読む画面に出ないコードも入れる',
      history: { enumerated: 0 },
      law: 'keys',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: [...(value as string[]), 'ERR_3'],
        })),
    },
  ],
});
