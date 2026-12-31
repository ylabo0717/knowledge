import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { openFileBody } from './file-body.js';

const FILE = '0123456';
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i);

/** 受け取る側が続きを求めた数だけ、中身と、そのときまでにストレージから読んだところを返す */
interface Seen {
  size: number;
  /** 求められる前に読んだところ */
  opened: string[];
  /** 求めるたびに受け取ったものと、それまでに読んだところ */
  steps: { got: string | null; reads: string[] }[];
  /** 先頭から読み直したときの全体 */
  again: string;
  /** 読み直すために、もう一度ストレージから読んだ回数。1 回で足りる大きさなら、持っているものを返す */
  againReads: number;
}

async function seen({
  start,
  end,
  piece,
  first,
}: {
  start: number;
  end: number;
  piece: number;
  first: number;
}): Promise<Seen> {
  const reads: string[] = [];
  const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);
  const body = await openFileBody(
    async (span) => {
      const part = FILE.slice(span.start, span.end + 1);
      reads.push(part);
      return Uint8Array.from(part, (c) => c.charCodeAt(0));
    },
    { start, end },
    piece,
    first,
  );
  const opened = [...reads];
  const steps: Seen['steps'] = [];
  const pieces = body.pieces();
  for (let done = false; !done && steps.length < 10; ) {
    const next = await pieces.next();
    done = next.done === true;
    steps.push({ got: next.done ? null : text(next.value), reads: [...reads] });
  }
  const before = reads.length;
  let again = '';
  for await (const part of body.pieces()) {
    again += text(part);
    if (again.length > FILE.length) break;
  }
  return { size: body.size, opened, steps, again, againReads: reads.length - before };
}

oracleProperty({
  id: 'file-body-pieces',
  owns: ['src/domain/file-body.ts#openFileBody'],
  law: {
    statement:
      '求められた部分を、抜けも重なりもなく順に返す。1 回に読むのは決めた大きさまでで、1 回で読み切れないときの最初の分は、さらに小さく読む。求められるまで次を読まない。最初の分だけは、応答を始める前に読む。大きさは中身と一致し、読み直しても同じ中身を返す。続きのある中身の先頭は、送り終えたら持ち続けない。',
    authority: '2026-12-30 の依頼「計測で重かった 8 件も直す」',
    limits:
      '7 バイトのファイルのすべての部分と、空のファイル。1 回に読む大きさは 1〜8 バイト。最初の分は、それ以下のすべて。',
  },
  histories: upTo(8).flatMap((n) =>
    upTo(n + 1).flatMap((f) => [
      { start: 0, end: -1, piece: n + 1, first: f + 1 },
      ...upTo(FILE.length).flatMap((start) =>
        upTo(FILE.length - start).map((more) => ({
          start,
          end: start + more,
          piece: n + 1,
          first: f + 1,
        })),
      ),
    ]),
  ),
  label: ({ start, end, piece, first }) => `${start}-${end}/${first},${piece}`,
  model: ({ start, end, piece, first }): Seen => {
    const want = FILE.slice(start, end + 1);
    const rest = want.slice(first);
    const parts =
      want.length <= piece
        ? [want]
        : [
            want.slice(0, first),
            ...upTo(Math.ceil(rest.length / piece)).map((i) =>
              rest.slice(i * piece, (i + 1) * piece),
            ),
          ];
    const steps = [...parts, null].map((got, i) => ({ got, reads: parts.slice(0, i + 1) }));
    return {
      size: want.length,
      opened: parts.slice(0, 1),
      steps,
      again: want,
      againReads: parts.length > 1 ? parts.length : 0,
    };
  },
  driver: async (scene, observe) => {
    observe('中身', await seen(scene).catch((error: unknown) => String(error)));
  },
  check: (_, trace, expected) =>
    differs('中身', '求められた部分だけ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '先に全部を読む',
      history: { enumerated: '0-1/1,1' },
      law: '求められた部分だけ',
      corrupt: () => [
        {
          checkpoint: '中身',
          value: {
            size: 2,
            opened: ['0', '1'],
            steps: [
              { got: '0', reads: ['0', '1'] },
              { got: '1', reads: ['0', '1'] },
              { got: null, reads: ['0', '1'] },
            ],
            again: '01',
            againReads: 2,
          },
        },
      ],
    },
  ],
});
