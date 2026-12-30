import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { chunkChecker, embeddingChunks } from './embedding.js';
import { semanticConditionsOf, timesIn } from './time-condition.js';

/** 言葉やノートに書いた値 1 つ。kind と value が同じなら同じ値。書き方（text）は問わない */
interface Written {
  kind: string;
  value: string;
  text: string;
  /** 言い切れない書き方か。同じ値があるとはみなすが、違う値を書いたとはみなさない。「題と見出し以外」なら、題と見出しでだけ言い切れる */
  unsure?: 'どこでも' | '題と見出し以外';
}
const written = (kind: string, value: string, ...texts: string[]): Written[] =>
  texts.map((text) => ({ kind, value, text }));

const unsure = (values: Written[], where: Written['unsure']): Written[] =>
  values.map((value) => ({ ...value, unsure: where }));

/** 言葉で指定する値と、ノートに書くことのある値（同じ値の別の書き方、桁の違う値、別の値、同じ数の別の単位） */
const groups: { asked: Written[]; noted: Written[] }[] = [
  {
    asked: written('日数', '180', '180日', '１８０日', '180 日'),
    noted: [
      ...written('日数', '180', '180日', '１８０ 日'),
      ...written('日数', '1800', '1800日'),
      ...written('日数', '1180', '1,180日'),
      ...written('日数', '90', '９０日'),
      ...written('人数', '180', '180人'),
      ...written('日', '18', '4月18日'),
      ...written('日数', '80', '80日程度'),
      ...written('数', '180', '180ページ'),
    ],
  },
  {
    asked: written('年', '2024', '2024年', '２０２４年度'),
    noted: [
      ...written('年', '2024', '2024年', '２０２４ 年', '2024/4/1', '2024-04-01', '令和６年'),
      ...written('年', '2023', '2023年', '2023-04-01'),
      ...written('年', '2023', '令和５年'),
      ...unsure(written('年', '2023', '2023', '2023版'), '題と見出し以外'),
      ...unsure(written('年', '2024', '2024'), '題と見出し以外'),
      ...written('年数', '10', '10年間'),
      ...written('人数', '2', '2人'),
      ...written('金額', '2000', '2000円'),
      ...written('文字数', '2000', '2000文字以内', '¥2000'),
      ...unsure(written('年', '2019', '2019年4月追記', '最終更新: 2019/11/1'), 'どこでも'),
      ...written('製品', '2019', 'Server 2019'),
      ...written('URL', '2023', 'https://example.com/2023/04/01/x'),
      ...written('番号', 'ERR_2001', 'ERR_2001'),
    ],
  },
  {
    asked: written('年', '2016', '平成28年'),
    noted: [
      ...written('年', '2016', '平成 28 年', '２８年度', '2016年'),
      ...written('年', '2017', '平成29年'),
      ...written('年', '2019', '令和元年'),
      ...written('年', '1953', '昭和28年'),
      ...unsure(written('年', '2014', '平成26年〜30年', '2014年4月〜17年3月'), 'どこでも'),
      ...written('人数', '28', '28人'),
    ],
  },
  {
    asked: written('年数', '10', '10年間'),
    noted: [
      ...written('年数', '10', '１０年'),
      ...written('年数', '5', '5年'),
      ...written('年', '2023', '2023年'),
      ...written('年', '2016', '平成28年'),
    ],
  },
  {
    asked: written('月', '12', '12月'),
    noted: [
      ...written('月', '12', '１２月'),
      ...written('月', '12', '2023-12-01'),
      ...written('月', '11', '11月', '2023/11/1'),
      ...written('比', '1/2', '1/2', '24/7'),
      ...written('月数', '12', '12か月'),
    ],
  },
  {
    asked: written('日', '20', '4月20日'),
    noted: [
      ...written('日', '20', '5月 20日', '4月10日、20日'),
      ...unsure(written('日', '20', '20日', '4月10日〜20日'), 'どこでも'),
      ...written('日', '10', '4月10日', '4月10日、15日'),
      ...unsure(written('日', '10', '4月10日〜15日', '4月10日から180日'), 'どこでも'),
      ...written('日数', '180', '180日'),
    ],
  },
  {
    asked: written('日数', '15', '15日'),
    noted: [
      ...written('日数', '15', '15日'),
      ...unsure(written('日数', '15', '4月15日'), 'どこでも'),
      ...written('日数', '3', '3日前'),
      ...written('日', '16', '4月16日'),
    ],
  },
  {
    asked: written('月数', '12', '12か月', '１２ヶ月'),
    noted: [...written('月数', '12', '12カ月'), ...written('月数', '6', '6か月')],
  },
  {
    asked: written('時間数', '24', '24時間'),
    noted: [...written('時間数', '24', '２４時間'), ...written('時間数', '48', '48時間')],
  },
  {
    asked: written('分', '30', '30分'),
    noted: [
      ...written('分', '30', '３０分'),
      ...written('分', '15', '15分'),
      ...written('時刻', '45', '15時45分'),
    ],
  },
  {
    // 午前とも午後とも書いていない 10時 は、22時 でもあり得る
    asked: written('時刻', '10', '10時'),
    noted: [
      ...written('時刻', '10', '１０時', '22時', '午後10時'),
      ...written('時刻', '11', '11時', '23時'),
      ...written('時間数', '11', '11時間'),
    ],
  },
];

const codes: { asked: string | null; noted: string; matches: boolean }[] = [
  { asked: null, noted: '', matches: true },
  { asked: 'ERR_42', noted: 'ERR_42', matches: true },
  { asked: 'ERR_42', noted: 'ERR_420', matches: false },
  { asked: 'ERR_42', noted: '', matches: false },
  { asked: 'v1.2', noted: 'v1.20', matches: false },
  { asked: '#123', noted: '#123', matches: true },
  { asked: '404', noted: '404', matches: true },
  { asked: '404', noted: '', matches: false },
];
const notes = ['', '（2019年 4 月追記）', '【平成30年10月更新】'];
const places = ['題', '題の先頭', '見出し', '節の先頭', '同じ節', 'ほかの節'] as const;

interface Case {
  query: string;
  asked: Written[];
  /** ノートに書いた値と場所。何も書かないノートもある */
  noted: { value: Written; place: (typeof places)[number] }[];
  code: (typeof codes)[number];
}

const caseOf = (
  asked: Written[],
  noted: Case['noted'],
  code: Case['code'] = { asked: null, noted: '', matches: true },
  note = '',
): Case => ({
  query: `${asked.map((v) => v.text).join('と')}の${code.asked === null ? '' : ` ${code.asked} の`}復旧の手順${note}`,
  asked,
  noted,
  code,
});

const cases: Case[] = [
  ...groups.flatMap(({ asked, noted }) =>
    asked.flatMap((value) => [
      caseOf([value], []),
      ...noted.flatMap((v) => places.map((place) => caseOf([value], [{ value: v, place }]))),
      // 探す節の値と、ほかの節の値の組。片方だけでは決まらない場合を確かめる
      ...noted.flatMap((a) =>
        noted.map((b) =>
          caseOf(
            [value],
            [
              { value: a, place: '同じ節' },
              { value: b, place: 'ほかの節' },
            ],
          ),
        ),
      ),
    ]),
  ),
  // 識別子と追記日は、日付・期間の条件がどう決まるときも、それぞれの決まりどおりに働く
  ...groups.flatMap(({ asked, noted }) =>
    [[], ...noted.slice(0, 4).map((value) => [{ value, place: '同じ節' as const }])].flatMap(
      (placed) =>
        codes.flatMap((code) => notes.map((note) => caseOf(asked.slice(0, 1), placed, code, note))),
    ),
  ),
  // 同じ単位の値を 2 つ指定した言葉と、単位の違う値を 2 つ指定した言葉
  ...[
    [...written('日数', '200', '200日'), ...written('日数', '300', '３００日')],
    [...written('年', '2024', '2024年'), ...written('日数', '300', '300日')],
  ].flatMap((asked) => {
    const noted = [
      ...asked,
      ...written('日数', '90', '90日'),
      ...written('年', '2023', '2023年'),
      ...written('人数', '300', '300人'),
    ];
    return noted.flatMap((a) =>
      noted.map((b) =>
        caseOf(asked, [
          { value: a, place: '同じ節' },
          { value: b, place: 'ほかの節' },
        ]),
      ),
    );
  }),
  // 条件のない言葉と、日付や期間に読めない数字
  caseOf(written('月', '4', '4月'), []),
  {
    ...caseOf([], [], { asked: '404', noted: '', matches: false }),
    query: '404 時の対応',
  },
  // 範囲を書いた言葉は、違う年のノートも使う
  {
    ...caseOf([], [{ value: { kind: '年', value: '2019', text: '2019年' }, place: '同じ節' }]),
    query: '2022年〜2025年の復旧の手順',
  },
  // 1 桁で書いた、候補がいくつもある値は、違う値のノートも使う
  ...[
    { query: '5年度の復旧の手順', value: { kind: '年', value: '2024', text: '2024年度' } },
    { query: '3時の復旧の手順', value: { kind: '時刻', value: '10', text: '10時' } },
  ].flatMap(({ query, value }) =>
    places.map((place) => ({ ...caseOf([], [{ value, place }]), query })),
  ),
  // 並べた数の最後のほかは、識別子のまま
  ...[
    { asked: '10', noted: '10', matches: true },
    { asked: '10', noted: '', matches: false },
  ].map((code) => ({
    ...caseOf(written('日数', '45', '45日'), [], code),
    query: '10、45日の復旧の手順',
  })),
];

const target = '探す節の手順';
function noteOf({ noted, code }: Case) {
  const at = (place: string) =>
    noted.filter((n) => n.place === place).map((n) => `、${n.value.text}`);
  const heading = `## 手順${at('見出し').join('')}`;
  const before = `書き出し${at('ほかの節').join('')}\n\n`;
  return {
    title: `${at('題の先頭')
      .map((text) => text.slice(1))
      .join('')} 復旧${at('題').join('')}`,
    body: `${before}${heading}\n\n${at('節の先頭')
      .map((text) => text.slice(1))
      .join('')}${target} ${code.noted} ${at('同じ節').join('')}`,
    headings: [{ depth: 2, text: heading.slice(3), anchor: '手順', offset: before.length }],
  };
}

const flip = (trace: readonly Observation[]) =>
  trace.map(({ checkpoint, value }) => ({ checkpoint, value: value !== true }));

oracleProperty({
  id: 'search-time-condition',
  owns: [
    'src/domain/time-condition.ts#semanticConditionsOf',
    'src/domain/time-condition.ts#timesIn',
    'src/domain/time-condition.ts#timeOf',
    'src/domain/time-condition.ts#meetsTimes',
    'src/domain/time-condition.ts#timesInText',
    'src/domain/time-condition.ts#timesInLabel',
    'src/domain/time-condition.ts#markVague',
    'src/domain/embedding.ts#chunkChecker',
  ],
  law: {
    statement:
      'どんな書き方でも、節を使うのは、識別子が節にあり、指定した日付・期間の種類ごとに、同じ値のどれかが節（題・見出しを含む）にあるか、その種類と言い切れる値が節にないとき。条件のある言葉では、ノートの節の範囲と合わないものは使わない。終わりの追記日は結果を変えない。',
    authority: '#252 の改善方針と完了条件、#31 の識別子の照合',
    limits:
      '漢数字は対象外。1 桁の値は、条件にしないことだけを調べる。添付ファイルの照合は semantic-contract.ts が確かめる。',
  },
  histories: cases,
  label: ({ query, noted }) =>
    `${query} | ${noted.map((n) => `${n.place}: ${n.value.text}`).join(' / ') || '値なし'}`,
  model: ({ asked, noted, code }) =>
    code.matches &&
    asked.every(({ kind }) => {
      const wanted = asked.filter((v) => v.kind === kind).map((v) => v.value);
      const same = noted.filter((n) => n.value.kind === kind && n.place !== 'ほかの節');
      const inSection = same.some((n) => wanted.includes(n.value.value));
      const other = same.some(
        ({ value: { unsure: where }, place }) =>
          where === undefined ||
          (where === '題と見出し以外' && ['題', '題の先頭', '見出し'].includes(place)),
      );
      return inSection || !other;
    }),
  driver: (input, observe) => {
    let result: unknown;
    try {
      const note = noteOf(input);
      const chunk = embeddingChunks(note).find((c) => c.text.includes(target));
      if (chunk === undefined) throw new Error('探す節がない');
      const conditions = semanticConditionsOf(input.query);
      const usable = chunkChecker(note, conditions);
      const conditional = conditions.identifiers.length + conditions.times.length > 0;
      const elsewhere = usable({ start: chunk.start, end: chunk.end + 1 });
      result = elsewhere === conditional ? '範囲の外の答えが違う' : usable(chunk);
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

/** 値の範囲の端と、範囲の外。? は言い切れない読み方、~ は範囲の端・組み合わせた長さ・割合 */
const readings: [text: string, reading: string][] = [
  ['1868年', 'year:1868'],
  ['2099年', 'year:2099'],
  ['2100年', ''],
  ['1867年', ''],
  ['100年', 'years:100'],
  ['101年', ''],
  ['元年', ''],
  ['12月', 'month:12'],
  ['13月', ''],
  ['12週間', 'weeks:12'],
  ['4月31日', 'month:4 day:31 days:31?'],
  ['4月32日', 'month:4 days:32'],
  ['31日', 'days:31 day:31?'],
  ['32日', 'days:32'],
  ['24時', 'hour:24'],
  ['25時', ''],
  ['24時間', 'hours:24'],
  ['15分45秒', 'minutes:15~ seconds:45~'],
  ['1949', ''],
  ['1950', 'year:1950?'],
  ['2039', 'year:2039?'],
  ['2040', ''],
  ['1868/12/31', 'year:1868 month:12 day:31'],
  ['1867/4/1', ''],
  ['2099/4/1', 'year:2099 month:4 day:1'],
  ['2100/4/1', ''],
  ['2024/0/1', ''],
  ['2024/13/1', ''],
  ['2024/4/32', ''],
  ['2024/4', 'year:2024? month:4?'],
  ['2024.4.1', 'year:2024? month:4? day:1?'],
  ['4月10日〜20日', 'month:4~ day:10~ days:10?~ day:20~ days:20?~'],
  ['10〜20時間', 'hours:10~ hours:20~'],
  ['10・20時間', 'hours:10 hours:20'],
  ['404、30分', 'minutes:404? minutes:30'],
  ['平成28年〜30年', 'year:2016~ year:2018~'],
  ['2023年〜24年', 'year:2023~ year:2024~'],
  ['2024年から30年間', 'year:2024~ years:30'],
  ['6か月15日', 'months:6~ days:15~ day:15?~'],
  ['4月10日から20日以内', 'month:4~ day:10~ days:10?~ days:20 day:20?'],
  ['15時45分', 'hour:15 minute:45'],
  ['午後3時', 'hour:15'],
  ['午前3時', 'hour:3'],
  ['3時', 'hour:3,15'],
  ['午前10時〜午後5時', 'hour:10~ hour:17~'],
  ['2020年代', 'year:2020?'],
  ['2022年〜', 'year:2022~'],
  ['〜2022年', 'year:2022~'],
  ['2022年4月1日（金）から', 'year:2022~ month:4~ day:1~ days:1?~'],
  ['午後12時', 'hour:12'],
  ['2022年度以降', 'year:2022~'],
  ['1日1回', 'days:1~ day:1?~'],
  ['1時間あたり', 'hours:1~'],
  ['2024年・99年', 'year:2024 year:2099'],
  ['2024年・100年', 'year:2024 years:100'],
  ['2024年・25年', 'year:2024 year:2025'],
  ['4月10日。20日', 'month:4 day:10 days:10? days:20 day:20?'],
  ['20日〜30日', 'days:20~ day:20?~ days:30~ day:30?~'],
  ['5,40日', 'days:5? day:5? days:40'],
  ['令和元年', 'year:2019'],
  ['64年度', 'year:1989,2082'],
  ['100年度', ''],
];

oracleProperty({
  id: 'search-time-reading',
  owns: ['src/domain/time-condition.ts#timesIn', 'src/domain/time-condition.ts#timeOf'],
  law: {
    statement:
      '日付と期間は、暦と時刻にあり得る範囲の値だけを読み、日付や期間と言い切れない書き方は、そうと分かる形で返す。',
    authority: '#252 の改善方針（日付・期間と識別子を分ける）',
    limits: '範囲の端と、読み方の種類ごとの代表だけを調べる。',
  },
  histories: readings.map(([text, reading]) => ({ text, reading })),
  label: ({ text }) => text,
  model: ({ reading }) => reading,
  driver: ({ text }, observe) => {
    let result: string;
    try {
      result = timesIn(text)
        .map(
          ({ unit, values, sure, vague }) =>
            `${unit}:${values.join()}${sure ? '' : '?'}${vague ? '~' : ''}`,
        )
        .join(' ');
    } catch (error) {
      result = String(error);
    }
    observe('読み方', result);
  },
  check: (_, trace, expected) => differs('読み方', 'reading', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '何も読まない',
      history: { enumerated: 0 },
      law: 'reading',
      corrupt: (trace) => trace.map(({ checkpoint }) => ({ checkpoint, value: '' })),
    },
  ],
});
