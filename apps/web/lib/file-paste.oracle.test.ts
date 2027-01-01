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
    : [[], ...upTo(length - 1).flatMap((files) => choices.map((file) => [...files, file]))];
const waiting = [[], ['image.jpg'], ['image.jpg（2 つ目）'], ['image.jpg', 'image.jpg（2 つ目）']];

interface Shown {
  uploads: { name: string; file: string; key: string }[];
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
  owns: ['lib/file-paste.ts#planFilePaste', 'lib/file-paste.ts#distinctNames'],
  law: {
    statement:
      'どんな名前のファイルをまとめて選んでも、待っている添付も含めて、画面に出す名前は 1 つも重ならない。待っている名前とも、それより前に選んだファイルの名前とも重ならなければ、ファイル名のまま出す',
    authority: 'issue #532 の完了条件「何枚かまとめて失敗しても、1 つずつ見分けられる」',
    limits:
      '1 回に選ぶファイルは 3 件まで、名前は 3 通り。上限ちょうどの大きさは file-paste.test.ts で確かめる',
  },
  histories: waiting.flatMap((shown) => upTo(3).map((files) => ({ shown, files }))),
  label: ({ shown, files }) =>
    `待ち[${shown.join()}]に[${files.map((f) => f.name + f.size).join()}]`,
  model: ({ files }) => ({
    sent: files.filter(sendable).map((f) => f.name),
    refused: files
      .filter((f) => !sendable(f))
      .map((f) => (f.size === 0 ? ['empty', '空です'] : ['tooLarge', '1 MB まで'])),
  }),
  driver: ({ shown, files }, observe) => {
    let keys = 0;
    try {
      const plan = planFilePaste(
        files.map(({ name, size }) => ({ name, size, type: '' }) as File),
        () => `k${++keys}`,
        1,
        shown,
        t,
      );
      observe('名前', {
        uploads: plan?.uploads.map(({ name, file, key }) => ({ name, file: file.name, key })) ?? [],
        rejected:
          plan?.rejected.map(({ reason, message }) => ({ reason, message: String(message) })) ?? [],
      } satisfies Shown);
    } catch (error) {
      observe('名前', { threw: String(error) });
    }
  },
  check: ({ shown, files }, trace, { sent, refused }) => {
    const value = trace[0]?.value as Partial<Shown> | undefined;
    const { uploads, rejected } = value ?? {};
    if (!uploads || !rejected) return broken('例外を投げない');
    const names = uploads.map((u) => u.name);
    const refusedNames = rejected.map((r) => r.message.split('」')[0]?.slice(1) ?? '');
    const all = [...shown, ...names, ...refusedNames];
    if (new Set(all).size !== all.length) return broken('重ならない');
    if (uploads.map((u) => u.file).join() !== sent.join() || !refusedFor(rejected, refused)) {
      return broken('選んだ順にすべて扱う');
    }
    if (uploads.some((u, i) => u.key !== `k${i + 1}`)) return broken('印を 1 つずつ分ける');
    if (uploads.some((u) => !u.name.startsWith(u.file))) return broken('ファイル名で始める');
    const before = [...shown];
    for (const file of files) {
      const name = (sendable(file) ? names : refusedNames).shift() ?? '';
      if (!before.includes(file.name) && name !== file.name) return broken('余計に付けない');
      before.push(name);
    }
    return pass;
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
    {
      name: '前の名前が重なったら、重ならない後ろの名前にも付ける',
      history: { enumerated: '待ち[image.jpg]に[image.jpg1,b.png1]' },
      law: '余計に付けない',
      corrupt: (trace) =>
        trace.map((o) => {
          const value = o.value as Shown;
          return {
            ...o,
            value: {
              ...value,
              uploads: value.uploads.map((u) => ({ ...u, name: `${u.file}（2 つ目）` })),
            },
          };
        }),
    },
  ],
});
