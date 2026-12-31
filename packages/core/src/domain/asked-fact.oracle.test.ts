import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { askedFactOf } from './asked-fact.js';
import { chunkChecker, embeddingChunks } from './embedding.js';
import { semanticConditionsOf } from './time-condition.js';

/** 節に書いた文。どの事実の答えになるかを、書き方から推し量らずに組で持つ */
interface Written {
  text: string;
  /** 答えになり得る事実。迷う書き方は答えとみなすので、数字のある文はどれも時期と版の答えになり得る */
  answers: string[];
  /** この文だけなら反対の値しか書いていないので使わない事実 */
  denies?: string;
  /** 反対の値のほかに数字を書いた文。上限か下限の答えかもしれない */
  number?: true;
  year?: number;
}
const sentences: Written[] = [
  {
    text: '山田花子は1950年に京都で生まれた',
    answers: ['生', '時期', '版'],
    number: true,
    year: 1950,
  },
  {
    text: '山田花子（1950年 - 2020年）は作家',
    answers: ['生', '没', '時期', '版'],
    number: true,
    year: 1950,
  },
  // だれの事実かは見ないので、別の人や言い換えた名前でも使う
  { text: '佐藤次郎は1950年に生まれた', answers: ['生', '時期', '版'], number: true, year: 1950 },
  { text: '山田花子は京都で生まれた', answers: [] },
  { text: '山田花子は2020年に亡くなった', answers: ['没', '時期', '版'], number: true, year: 2020 },
  { text: '山田花子は病気で亡くなった', answers: [] },
  { text: '山田花子の敷地は300平方メートル', answers: ['面積', '時期', '版'], number: true },
  { text: '上限は20MB', answers: ['上限', '時期', '版'], denies: '下限' },
  { text: '20MBまで', answers: ['上限', '時期', '版'], number: true },
  { text: '下限は1KB', answers: ['下限', '時期', '版'], denies: '上限' },
  { text: '上限はない', answers: ['上限'], denies: '下限' },
  { text: '1KB以上', answers: ['下限', '時期', '版'], number: true },
  { text: '本体は最新版を使う', answers: ['版'] },
  { text: '導入の手順を読む', answers: [] },
  { text: '春に廃止した', answers: ['時期'] },
  // 「日本」の日は時期ではない
  { text: '日本では使われないので廃止した', answers: [] },
];

const questions: { q: string; fact?: string; year?: number }[] = [
  { q: '山田花子はいつ生まれた？', fact: '生' },
  { q: '山田花子の生年月日は?', fact: '生' },
  { q: '山田花子が亡くなったのはいつですか？', fact: '没' },
  { q: '山田花子の面積はどれくらい？', fact: '面積' },
  { q: '機能を廃止したのはいつ？', fact: '時期' },
  { q: '1950年の機能はいつ廃止された？', fact: '時期', year: 1950 },
  { q: '1950年の容量の上限は？', fact: '上限', year: 1950 },
  { q: '容量の上限は？', fact: '上限' },
  { q: '容量の下限は？', fact: '下限' },
  { q: '本体はどのバージョンから使える？', fact: '版' },
  { q: '本体のバージョンは？', fact: '版' },
  { q: '山田花子はどこで生まれた？' },
  { q: '山田花子はどこでいつ生まれた？' },
  { q: '山田花子はいつ生まれて、いつ亡くなった？' },
  { q: '容量の上限および下限は？' },
  { q: 'いつ何を廃止した？' },
  { q: '本体はどのバージョンでいつ廃止した？' },
  { q: '山田花子はどの病院でいつ生まれた？' },
  { q: '上限を超えたときの対処' },
  { q: '1950年の導入の手順', year: 1950 },
];

const places = ['題', '見出し', '同じ節', 'ほかの節'] as const;
interface Case {
  question: (typeof questions)[number];
  noted: { place: (typeof places)[number]; written: Written }[];
}
const pairs = sentences.flatMap((a, i) => sentences.slice(i + 1).map((b) => [a, b] as const));
const cases: Case[] = questions.flatMap((question) => [
  { question, noted: [] },
  ...sentences.flatMap((written) =>
    places.map((place) => ({ question, noted: [{ place, written }] })),
  ),
  ...pairs.flatMap(([a, b]) =>
    (['見出し', 'ほかの節'] as const).map((place) => ({
      question,
      noted: [
        { place, written: a },
        { place: '同じ節' as const, written: b },
      ],
    })),
  ),
]);

const target = '探す節';
function noteOf({ noted }: Case) {
  const at = (place: string) =>
    noted
      .filter((n) => n.place === place)
      .map((n) => `。${n.written.text}`)
      .join('');
  const before = `書き出し${at('ほかの節')}\n\n`;
  const heading = `節${at('見出し')}`;
  return {
    title: `題${at('題')}`,
    body: `${before}## ${heading}\n\n${target}${at('同じ節')}`,
    headings: [{ depth: 2, text: heading, anchor: '節', offset: before.length }],
  };
}

const flip = (trace: readonly Observation[]) =>
  trace.map(({ checkpoint, value }) => ({ checkpoint, value: value !== true }));

oracleProperty({
  id: 'search-asked-fact',
  owns: [
    'src/domain/asked-fact.ts#askedFactOf',
    'src/domain/asked-fact.ts#writesFact',
    'src/domain/asked-fact.ts#limited',
    'src/domain/embedding.ts#chunkChecker',
  ],
  law: {
    statement:
      '決まった事実を尋ねる言葉では、その答えになり得る文字が、題・見出し・節のどこかにある節だけを使う。上限と下限は、反対の値だけを書いた節だけを外す。尋ねていない言葉と、2 つ以上を尋ねた言葉では外さない。日付の条件があれば、両方に合う節だけを使う。',
    authority: '#253 の完了条件（正解がある場合と、同じ話題で答えない候補だけの場合の対）',
    limits:
      '書き方の一覧の網羅と、答えの正しさは対象外（公開データの評価で確かめる）。添付ファイルの照合は semantic-contract.ts が確かめる。',
  },
  histories: cases,
  label: ({ question, noted }) =>
    `${question.q} | ${noted.map((n) => `${n.place}: ${n.written.text}`).join(' / ') || 'なし'}`,
  model: ({ question: { fact, year }, noted }) => {
    const seen = noted.filter((n) => n.place !== 'ほかの節').map((n) => n.written);
    const years = seen.flatMap((w) => w.year ?? []);
    if (year !== undefined && years.length > 0 && !years.includes(year)) return false;
    if (fact === undefined || seen.some((w) => w.answers.includes(fact))) return true;
    if (fact !== '上限' && fact !== '下限') return false;
    return seen.some((w) => w.number) || !seen.some((w) => w.denies === fact);
  },
  driver: (input, observe) => {
    let result: unknown;
    try {
      const note = noteOf(input);
      const chunk = embeddingChunks(note).find((c) => c.text.includes(target));
      if (chunk === undefined) throw new Error('探す節がない');
      const { q } = input.question;
      result = chunkChecker(note, { ...semanticConditionsOf(q), asked: askedFactOf(q) })(chunk);
    } catch (error) {
      result = { error: String(error) };
    }
    observe('使うか', result);
  },
  check: (_, trace, expected) => differs('使うか', 'usable', trace[0]?.value, expected) ?? pass,
  calibrations: [
    { name: '使うかどうかが逆', history: { enumerated: 0 }, law: 'usable', corrupt: flip },
  ],
});
