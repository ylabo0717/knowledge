import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { rankCandidates } from './connection.js';
import type { NoteSummary } from './note.js';

/** 見つけたノート。題への言及があるか、題に起点のコードがあるか、起点と同じタグがあるか */
interface Found {
  isNamed: boolean;
  hasCode: boolean;
  isTagged: boolean;
}

interface Input {
  /** 新しい順 */
  found: Found[];
  sourceTags: string[];
}

const flags = [true, false];
const each = flags.flatMap((isNamed) =>
  flags.flatMap((hasCode) => flags.map((isTagged): Found => ({ isNamed, hasCode, isTagged }))),
);
const sequences = (length: number): Found[][] =>
  length === 0 ? [[]] : sequences(length - 1).flatMap((s) => each.map((next) => [...s, next]));
const histories: Input[] = [1, 2, 3].flatMap((length) =>
  sequences(length).flatMap((found) =>
    [[], ['ImgConv']].map((sourceTags) => ({ found, sourceTags })),
  ),
);

/** 早く並ぶ順。題への言及は、タグによらず先 */
const ORDER: ((f: Found) => boolean)[] = [
  (f) => f.isNamed && f.hasCode,
  (f) => f.isNamed,
  (f) => f.isTagged && f.hasCode,
  (f) => f.isTagged,
  (f) => f.hasCode,
  () => true,
];

const code = { text: 'ERR_1', at: 9 };

oracleProperty({
  id: 'connection-rank',
  owns: ['src/domain/connection.ts#rankCandidates', 'src/domain/connection.ts#rankOf'],
  law: {
    statement:
      '見つけたノートは 1 件も外さず、題への言及があるもの、起点と共通のタグがあるもの、どちらもないものの順に並べる。それぞれの中では、題に起点のコードがあるもの、公開した日時の新しいものの順。起点にタグがなければ、相手のタグで順は変わらない。',
    authority: 'rankCandidates と CandidateRank のコメント、connections.test.ts',
    limits:
      'ノート 3 件、コード 1 つまで。起点での言及の位置、古いという印、ID での順は connections.test.ts で確かめる。',
  },
  histories,
  label: ({ found, sourceTags }) =>
    `${found
      .map(
        (f) =>
          `${f.isNamed ? '題への言及' : '言及なし'}${f.hasCode ? '＋題のコード' : ''}${f.isTagged ? '＋タグ' : ''}`,
      )
      .join('、')}（起点のタグ${sourceTags.length > 0 ? 'あり' : 'なし'}）`,
  model: ({ found, sourceTags }) => {
    const known = found.map((f, i) => ({
      id: `n${i}`,
      place: ORDER.findIndex((is) => is({ ...f, isTagged: f.isTagged && sourceTags.length > 0 })),
    }));
    return ORDER.flatMap((_, place) => known.filter((k) => k.place === place).map(({ id }) => id));
  },
  driver: ({ found, sourceTags }, observe) => {
    const ranked = rankCandidates(
      sourceTags,
      {
        titles: new Map([
          ['名', 5],
          ['名 ERR_1', 5],
        ]),
        codes: [code],
        codesOmitted: false,
      },
      // 渡す順によらないことも確かめるため、古いものから渡す
      found
        .map((f, i) => ({
          note: {
            id: `n${i}`,
            title: `${f.isNamed ? '名' : '別'}${f.hasCode ? ' ERR_1' : ''}`,
            tags: f.isTagged ? ['画像', 'imgconv'] : ['通信'],
            status: 'normal',
            updatedAt: new Date(1_000_000 - i),
          } as NoteSummary,
          revision: 1,
          mention: code,
        }))
        .toReversed(),
    );
    observe(
      '並び',
      ranked.map(({ note }) => note.id),
    );
  },
  check: (_, trace, expected) => differs('並び', 'order', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '共通のタグがあるものを後ろに並べる',
      history: {
        enumerated: histories.findIndex(
          ({ found: [a, b, c], sourceTags }) =>
            sourceTags.length > 0 &&
            a &&
            b &&
            !c &&
            !a.isNamed &&
            !b.isNamed &&
            !a.hasCode &&
            b.isTagged,
        ),
      },
      law: 'order',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: (value as string[]).toReversed(),
        })),
    },
  ],
});
