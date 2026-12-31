import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { htmlFrameResponse } from './html-frame.js';

const DOCUMENTS = {
  先読み: Buffer.from('a<link rel="x">b'),
  続くタグ: Buffer.from('<a href="x"><set>'),
  数式: Buffer.from('<mi href="//x">'),
  スクリプト: Buffer.from('<script>1</script'),
  閉じないタグ: Buffer.from('x<iframe'),
  日本語: Buffer.from('<p>あい'),
  文字コードが違う: Buffer.from([0x3c, 0x70, 0x3e, 0x82, 0xa0, 0x3c]),
  空: Buffer.alloc(0),
};
type Name = keyof typeof DOCUMENTS;
const NAMES = Object.keys(DOCUMENTS) as Name[];

/** 2 か所までで切った分け方。切らないものも含む */
const cutsOf = ({ length }: Buffer) => {
  const places = Array.from({ length }, (_, i) => i);
  return places.flatMap((a) => places.filter((b) => b >= a).map((b) => [a, b] as const));
};

type Shown = Awaited<ReturnType<typeof shown>>;

async function shown(html: Buffer, cuts: readonly number[], staticOnly: boolean) {
  const edges = [0, ...cuts, html.length];
  const pieces = async function* () {
    for (const [i, end] of edges.slice(1).entries()) yield html.subarray(edges[i], end);
  };
  const res = await htmlFrameResponse({ size: html.length, pieces }, staticOnly);
  const body = Buffer.from(await res.arrayBuffer()).toString('latin1');
  const length = res.headers.get('content-length');
  return {
    type: res.headers.get('content-type'),
    // スクリプトを止める表示の長さは、読み替えるまで分からないので示さない
    length: length === null ? null : Number(length) - body.length,
    body,
  };
}

oracleProperty({
  id: 'html-frame-pieces',
  owns: [
    'src/html-frame.ts#disarmed',
    'src/html-frame.ts#withLinks',
    'src/html-frame.ts#isUtf8',
    'src/html-frame.ts#htmlFrameResponse',
  ],
  law: {
    statement:
      '投稿された HTML は、どこで分けて読んでも、分けずに読んだときと同じ中身と文字コードで返す。タグの途中で分かれても、外へつながるタグを打ち消す。',
    authority: 'apps/api/src/html-frame.ts の DISARMED と htmlFrameResponse の説明',
    limits: `${NAMES.length} 種類の短い HTML を、2 か所までで分けるすべての場合。スクリプトを動かす表示と止める表示。`,
  },
  histories: NAMES.flatMap((name) =>
    [[0, 0] as const, ...cutsOf(DOCUMENTS[name])].flatMap((cuts) =>
      [false, true].map((staticOnly) => ({ name, cuts, staticOnly })),
    ),
  ),
  label: ({ name, cuts, staticOnly }) => `${name} ${cuts.join(',')} ${staticOnly ? '止' : '動'}`,
  model: () => null,
  driver: async ({ name, cuts, staticOnly }, observe) => {
    observe('分けない応答', await shown(DOCUMENTS[name], [], staticOnly));
    observe('応答', await shown(DOCUMENTS[name], cuts, staticOnly));
  },
  check: ({ name, staticOnly }, trace) => {
    const [expected, seen] = trace.map((o) => o.value) as [Shown, Shown];
    const type = name === '文字コードが違う' ? 'text/html' : 'text/html; charset=utf-8';
    // 分けないときの応答も同じ関数なので、そろって壊れていないことも見る
    const kept = DOCUMENTS[name].toString('latin1').replaceAll('<', '');
    const wrong =
      staticOnly &&
      (/href=(?!"#)/.test(seen.body) ||
        (name === '先読み' && !seen.body.includes('<link rel="stylesheet" rel="x">')) ||
        (name === 'スクリプト') !== seen.body.includes('<p style='));
    return (
      differs('応答', '分け方で変わらない', seen, expected) ??
      differs(
        '応答',
        '打ち消しと文字コード',
        { type: seen.type, length: seen.length, wrong },
        { type, length: staticOnly ? null : 0, wrong: false },
      ) ??
      differs(
        '応答',
        '中身を残す',
        staticOnly || seen.body.replaceAll('<', '').startsWith(kept),
        true,
      ) ??
      pass
    );
  },
  calibrations: [
    {
      name: '分かれたタグを打ち消さない',
      history: { enumerated: '先読み 3,3 止' },
      law: '分け方で変わらない',
      corrupt: ([whole]) => [
        ...(whole ? [whole] : []),
        {
          checkpoint: '応答',
          value: { type: 'text/html; charset=utf-8', length: null, body: 'a<link rel="x">b' },
        },
      ],
    },
  ],
});
