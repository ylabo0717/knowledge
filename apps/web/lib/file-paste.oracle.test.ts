import { MIB } from '@knowledge/contract';
import { oracleProperty, pass, violation } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import { planFilePaste } from './file-paste';

const t = wordsIn('BodyEditor');
/** ファイルの名前と大きさ。もとから「（2 つ目）」の付いた名前と、空か大きすぎて送らないファイルを含める */
const choices = [
  { name: 'image.jpg', size: 1 },
  { name: 'image.jpg', size: 0 },
  { name: 'image.jpg', size: 2 * MIB },
  { name: 'image.jpg（2 つ目）', size: 1 },
  { name: 'b.png', size: 1 },
];
type Choice = (typeof choices)[number];
const upTo = (length: number): Choice[][] =>
  length === 0
    ? [[]]
    : [
        ...upTo(length - 1),
        ...upTo(length - 1)
          .filter((files) => files.length === length - 1)
          .flatMap((files) => choices.map((file) => [...files, file])),
      ];
const waiting = [[], ['image.jpg'], ['image.jpg（2 つ目）'], ['image.jpg', 'image.jpg（2 つ目）']];

interface Shown {
  uploads: { name: string; file: string }[];
  rejected: { reason: string; message: string }[];
}

const sendable = ({ size }: Choice) => size === 1;
/** 送らなかったファイルの、わけの種類と文が合うか */
const refusedFor = (rejected: Shown['rejected'], expected: string[][]) =>
  rejected.length === expected.length &&
  rejected.every(
    ({ reason, message }, i) =>
      reason === expected[i]?.[0] && message.includes(expected[i]?.[1] ?? ''),
  );

const broken = (law: string) => violation('名前', law, law);

oracleProperty({
  id: 'attachment-names',
  owns: ['lib/file-paste.ts#planFilePaste', 'lib/file-paste.ts#distinctName'],
  law: {
    statement:
      'どんな名前のファイルをまとめて選んでも、待っている添付も含めて、画面に出す名前は 1 つも重ならない。もとから重ならなければ、ファイル名のまま出す',
    authority: 'issue #532 の完了条件「何枚かまとめて失敗しても、1 つずつ見分けられる」',
    limits:
      '1 回に選ぶファイルは 3 件まで、名前は 3 通り。上限ちょうどの大きさは file-paste.test.ts で確かめる',
  },
  histories: waiting.flatMap((shown) => upTo(3).map((files) => ({ shown, files }))),
  label: ({ shown, files }) =>
    `待ち[${shown.join()}]に[${files.map((f) => f.name + f.size).join()}]`,
  model: ({ shown, files }) => ({
    sent: files.filter(sendable).map((f) => f.name),
    refused: files
      .filter((f) => !sendable(f))
      .map((f) => (f.size === 0 ? ['empty', '空です'] : ['tooLarge', '1 MB まで'])),
    plain: new Set([...shown, ...files.map((f) => f.name)]).size === shown.length + files.length,
  }),
  driver: ({ shown, files }, observe) => {
    try {
      const plan = planFilePaste(
        files.map(({ name, size }) => ({ name, size, type: '' }) as File),
        () => 'k',
        1,
        shown,
        t,
      );
      observe('名前', {
        uploads: plan?.uploads.map(({ name, file }) => ({ name, file: file.name })) ?? [],
        rejected: plan?.rejected ?? [],
      } satisfies Shown);
    } catch (error) {
      observe('名前', { threw: String(error) });
    }
  },
  check: ({ shown }, trace, { sent, refused, plain }) => {
    const value = trace[0]?.value as Partial<Shown> | undefined;
    const { uploads, rejected } = value ?? {};
    if (!uploads || !rejected) return broken('例外を投げない');
    const names = uploads.map((u) => u.name);
    const all = [...shown, ...names, ...rejected.map((r) => r.message.split('」')[0]?.slice(1))];
    if (new Set(all).size !== all.length) return broken('重ならない');
    if (uploads.map((u) => u.file).join() !== sent.join() || !refusedFor(rejected, refused)) {
      return broken('選んだ順にすべて扱う');
    }
    if (uploads.some((u) => !u.name.startsWith(u.file))) return broken('ファイル名で始める');
    return plain && names.join() !== sent.join() ? broken('余計に付けない') : pass;
  },
  calibrations: [
    {
      name: '同じ名前をそのまま出す',
      history: { enumerated: '待ち[]に[image.jpg1,image.jpg1]' },
      law: '重ならない',
      corrupt: (trace) =>
        trace.map((o) => {
          const value = o.value as Shown;
          return {
            ...o,
            value: { ...value, uploads: value.uploads.map((u) => ({ ...u, name: u.file })) },
          };
        }),
    },
  ],
});
