import { MIB } from '@knowledge/contract';
import { oracleProperty, pass, violation } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import { distinctName, distinctNames, planFilePaste } from './file-paste';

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

/** 本文に並べた画像の説明。もとから番号の付いた名前が、番号を付けた名前と重なる場合を含める */
const described = ['image', 'image（2 つ目）', 'b'];
const rows = (length: number): string[][] =>
  length === 0 ? [[]] : rows(length - 1).flatMap((row) => described.map((name) => [...row, name]));

oracleProperty({
  id: 'name-counting',
  owns: ['lib/file-paste.ts#distinctNames', 'lib/file-paste.ts#distinctName'],
  law: {
    statement:
      '本文に同じ名前がいくつ並んでも、出す名前は重ならず、番号の付いた文を作る回数は名前の数を超えない。1 つだけ決めるときも同じ名前になる',
    authority: 'PR #621 のレビュー。本文には同じ名前の画像を数の上限なく並べられる',
    limits: '並べる名前は 5 つまで。2,000 個の場合は file-paste.test.ts で確かめる',
  },
  histories: [1, 2, 3, 4, 5].flatMap(rows),
  label: (names) => names.join(),
  model: (names) => names.length,
  driver: (names, observe) => {
    let made = 0;
    const counted = new Proxy(t, {
      apply: (words, self, values) => {
        made++;
        return Reflect.apply(words, self, values);
      },
    });
    const distinct = distinctNames([], counted);
    const shown = names.map(distinct);
    const before = shown.slice(0, -1);
    observe('決めた名前', { shown, made, one: distinctName(names.at(-1) ?? '', before, t) });
  },
  check: (_, trace, count) => {
    const value = trace[0]?.value as { shown: string[]; made: number; one: string } | undefined;
    if (!value) return broken('例外を投げない');
    const { shown, made, one } = value;
    if (new Set(shown).size !== count) return broken('重ならない');
    if (made > count) return broken('回数');
    return one === shown.at(-1) ? pass : broken('1 つだけ決めても同じ');
  },
  calibrations: [
    {
      name: '番号を毎回 2 から試し直す',
      history: { enumerated: 'image,image,image,image' },
      law: '回数',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { ...(o.value as object), made: 6 } })),
    },
  ],
});
