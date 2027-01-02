import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { compactSchema } from './tool-schema.js';

type Shape = Record<string, unknown>;
/** 送る前の形と、引数・応答それぞれの、送るべき形 */
type Case = [full: Shape, input: Shape, output: Shape];

const same = (shape: Shape): Case => [shape, shape, shape];
const SAFE = 9007199254740991;
const START = { type: 'integer', minimum: 0 };
const END = { type: 'integer', exclusiveMinimum: 0 };
/** 2 つの要素の並び */
const pair = (prefixItems: Shape[], items: unknown): Shape => ({
  type: 'array',
  prefixItems,
  items,
  minItems: 2,
  maxItems: 2,
});
/** 1 つの項目の形 */
const leaves: Record<string, Case> = {
  日時: [
    { type: 'string', format: 'date-time', pattern: '^\\d{4}$' },
    { type: 'string', format: 'date-time' },
    { type: 'string', format: 'date-time' },
  ],
  種類のない正規表現: same({ type: 'string', pattern: '^[0-9a-f]{64}$' }),
  範囲のない整数: [
    { type: 'integer', minimum: -SAFE, maximum: SAFE },
    { type: 'integer' },
    { type: 'integer' },
  ],
  範囲のある整数: same({ type: 'integer', minimum: 1, maximum: 100 }),
  上だけが既定の整数: [
    { type: 'integer', minimum: 0, maximum: SAFE },
    { type: 'integer', minimum: 0 },
    { type: 'integer', minimum: 0 },
  ],
  選択肢: same({ type: 'string', enum: ['pattern', '$schema'], default: 'pattern' }),
  null: same({ type: 'null' }),
  決まった長さの並び: [
    pair(
      [
        { ...START, maximum: SAFE },
        { ...END, maximum: SAFE },
      ],
      false,
    ),
    pair([START, END], { anyOf: [START, END] }),
    pair([START, END], false),
  ],
  続きのある並び: same({ type: 'array', prefixItems: [START], items: END, minItems: 1 }),
};
const each = (part: Case, wrap: (shape: Shape) => Shape): Case => [
  wrap(part[0]),
  wrap(part[1]),
  wrap(part[2]),
];
/** 項目を入れる形。名前が、除く項目と同じ利用者のデータも入れる */
const wraps: Record<string, (part: Case) => Case> = {
  そのまま: (part) => part,
  項目: (part) =>
    each(part, (shape) => ({
      type: 'object',
      properties: { pattern: shape, format: { type: 'string' }, $schema: shape, minimum: shape },
      required: ['pattern', 'minimum'],
    })),
  知らない項目を断る: ([full, input, output]) => [
    { type: 'object', properties: { a: full }, additionalProperties: false },
    { type: 'object', properties: { a: input }, additionalProperties: false },
    { type: 'object', properties: { a: output } },
  ],
  名前の決まらない項目: (part) =>
    each(part, (shape) => ({ type: 'object', additionalProperties: shape })),
  並び: (part) => each(part, (shape) => ({ type: 'array', items: shape, minItems: 1 })),
  どれか: (part) => each(part, (shape) => ({ anyOf: [shape, { type: 'null' }] })),
  名前付き: (part) =>
    each(part, (shape) => ({ $ref: '#/$defs/maximum', $defs: { maximum: shape } })),
};
const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

oracleProperty({
  id: 'compact-tool-schema',
  owns: ['src/tool-schema.ts#compactSchema'],
  law: {
    statement:
      'ツールの形から除くのは、ほかの所で分かることのくり返しだけで、項目の名前・型・必須・選択肢・自分で決めた範囲と正規表現はすべて残る。引数の長さの決まった並びでは、続きを断る印（items: false）だけを、受け付ける値を変えずに、どの位置かを問わない要素の形に言い換える。',
    authority:
      '#562。言い換えは VS Code 1.129.1 の Copilot の normalizeToolSchema（配列に items を求める）',
    limits: '入れ物を 2 段まで重ねる。',
  },
  histories: Object.keys(leaves).flatMap((leaf) =>
    Object.keys(wraps).flatMap((inner) =>
      Object.keys(wraps).flatMap((outer) =>
        (['input', 'output'] as const).map((io) => ({ leaf, inner, outer, io })),
      ),
    ),
  ),
  label: ({ leaf, inner, outer, io }) => `${io} ${outer}＞${inner}＞${leaf}`,
  model: (history) => caseOf(history)[history.io === 'input' ? 1 : 2],
  driver: (history, observe) => {
    const full = { $schema: DRAFT, ...caseOf(history)[0] };
    const before = JSON.stringify(full);
    let shape: unknown;
    try {
      shape = compactSchema(full, history.io);
    } catch (error) {
      shape = error;
    }
    observe('形', shape);
    // 元の形は、引数の確かめにも使う
    observe('元の形', JSON.stringify(full) === before);
  },
  check: (_, trace, expected) =>
    differs('形', '残すもの', trace[0]?.value, expected) ??
    differs('元の形', '元を変えない', trace[1]?.value, true) ??
    pass,
  calibrations: [
    {
      name: '項目の名前まで除く',
      history: { enumerated: 'input 項目＞そのまま＞null' },
      law: '残すもの',
      corrupt: (trace) =>
        trace.map((entry, at) =>
          at === 0
            ? {
                ...entry,
                value: {
                  type: 'object',
                  properties: { format: { type: 'string' } },
                  required: ['pattern', 'minimum'],
                },
              }
            : entry,
        ),
    },
  ],
});

function caseOf({ leaf, inner, outer }: { leaf: string; inner: string; outer: string }): Case {
  const [part, within, around] = [leaves[leaf], wraps[inner], wraps[outer]];
  if (!part || !within || !around) throw new Error('場面がない');
  return around(within(part));
}
