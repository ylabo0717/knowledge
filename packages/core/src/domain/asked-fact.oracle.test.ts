import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { askedFactOf } from './asked-fact.js';
import { chunkChecker, embeddingChunks } from './embedding.js';
import { semanticConditionsOf } from './time-condition.js';

/** 節に書いた文。どの事実の答えになるかを、書き方から推し量らずに組で持つ */
interface Written {
  text: string;
  answers: string[];
  /** 対象の名前として足りるだけ書いた名前 */
  named?: string;
  /** 反対の値だけを書いた文で、合わせて別の文に答えがなければ使わない事実 */
  denies?: string[];
  year?: number;
}
const NAME = '山田花子';
const FOREIGN = 'ハンス・フォン・ミュラー';
// 版は数字だけで書くことがあるので、数字のある文はどれも版の答えになり得る
const sentences: Written[] = [
  {
    text: `${NAME}は1950年に京都で生まれた`,
    answers: ['生', '時期', '版'],
    named: NAME,
    year: 1950,
  },
  {
    text: `${NAME}（1950年 - 2020年）は作家`,
    answers: ['生', '没', '時期', '版'],
    named: NAME,
    year: 1950,
  },
  { text: '佐藤次郎は1950年に生まれた', answers: ['生', '時期', '版'], year: 1950 },
  {
    text: `${FOREIGN}は1950年に生まれた`,
    answers: ['生', '時期', '版'],
    named: FOREIGN,
    year: 1950,
  },
  // 名前は、半分より少ないと別の人と見分けられない。名字か名前だけなら足りる
  { text: 'ミュラーは1950年に生まれた', answers: ['生', '時期', '版'], year: 1950 },
  { text: '花子は1950年に生まれた', answers: ['生', '時期', '版'], named: NAME, year: 1950 },
  { text: `${NAME}は京都で生まれた`, answers: [], named: NAME },
  { text: `${NAME}は2020年に亡くなった`, answers: ['没', '時期', '版'], named: NAME, year: 2020 },
  { text: `${NAME}は病気で亡くなった`, answers: [], named: NAME },
  { text: `${NAME}の敷地は300平方メートル`, answers: ['面積', '版'], named: NAME },
  { text: '上限は20MB', answers: ['上限', '版'], denies: ['下限'] },
  { text: '20MBまで', answers: ['上限', '版'] },
  { text: '下限は1KB', answers: ['下限', '版'], denies: ['上限'] },
  { text: '1KB以上', answers: ['下限', '版'] },
  // 時期は、版で答えることもある
  { text: '本体はバージョン16.2', answers: ['時期', '版'] },
  { text: '導入の手順を読む', answers: [] },
  { text: '昨年の春に廃止した', answers: ['時期'] },
];

const questions: { q: string; fact?: string; needsName?: string; year?: number }[] = [
  { q: `${NAME}はいつ生まれた？`, fact: '生', needsName: NAME },
  { q: `${FOREIGN}はいつ生まれた？`, fact: '生', needsName: FOREIGN },
  { q: `${NAME}の生年月日は?`, fact: '生', needsName: NAME },
  { q: `${NAME}が亡くなったのはいつですか？`, fact: '没', needsName: NAME },
  { q: `${NAME}の面積はどれくらい？`, fact: '面積', needsName: NAME },
  { q: '機能を廃止したのはいつ？', fact: '時期' },
  { q: '1950年の機能はいつ廃止された？', fact: '時期', year: 1950 },
  { q: '1950年の容量の上限は？', fact: '上限', year: 1950 },
  { q: '容量の上限は？', fact: '上限' },
  { q: '容量の下限は？', fact: '下限' },
  { q: '本体のバージョンは？', fact: '版' },
  { q: `${NAME}はどこで生まれた？` },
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
    'src/domain/asked-fact.ts#subjectOf',
    'src/domain/embedding.ts#chunkChecker',
  ],
  law: {
    statement:
      '決まった事実を尋ねる言葉では、その答えの書き方と、要るなら対象の名前の半分が、題・見出し・節のどこかにある節だけを使う。上限と下限は、反対の値だけを書いた節だけを外す。尋ねていない言葉では外さない。日付の条件があれば、両方に合う節だけを使う。',
    authority: '#253 の完了条件（正解がある場合と、同じ話題で答えない候補だけの場合の対）',
    limits:
      '書き方の一覧の網羅と、答えの正しさは対象外（公開データの評価で確かめる）。添付ファイルの照合は semantic-contract.ts が確かめる。',
  },
  histories: cases,
  label: ({ question, noted }) =>
    `${question.q} | ${noted.map((n) => `${n.place}: ${n.written.text}`).join(' / ') || 'なし'}`,
  model: ({ question: { fact, needsName, year }, noted }) => {
    const seen = noted.filter((n) => n.place !== 'ほかの節').map((n) => n.written);
    const years = seen.flatMap((w) => w.year ?? []);
    if (year !== undefined && years.length > 0 && !years.includes(year)) return false;
    if (fact === undefined) return true;
    const answered = seen.some((w) => w.answers.includes(fact));
    if (fact === '上限' || fact === '下限') {
      return answered || !seen.some((w) => w.denies?.includes(fact));
    }
    return answered && (needsName === undefined || seen.some((w) => w.named === needsName));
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
