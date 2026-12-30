import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { chunkChecker } from '../domain/embedding.js';
import type { SemanticHit, SemanticQuery } from '../ports/index.js';
import { searchNotesHybrid } from './search.js';

const cases = [
  ['いつ生まれた？', '北の町で生まれた。1921年に転居した。', false],
  ['生年月日は？', '３人兄弟の長男。2020年没。', false],
  ['何年生まれ？', '北の町で生まれて2年後に転居。', false],
  ['生まれたのはいつ？', '明治元年に生まれた。', true],
  ['いつ生まれた？', '山田（１８８１年３月４日 - １９４６年）', true],
  ['いつ生まれた？', '山田（別名は山川。1841年 - 1915年）', true],
  ['いつ生まれた？', '山田（1841年、江戸 – 1915年、東京）', true],
  ['いつ生まれた？', '山田（1841年（天保12年） - 大正4年（1915年））', true],
  ['いつ生まれた？', '作家が生まれて100年後に記念館が開いた。', false],
  ['いつ誕生した？', '組織は1947年に設立された。', true],
  ['誕生したのはいつ？', 'この用語を初めて用いたのは1960年。', true],
  ['いつ生まれた？', '山田（1951年頃 – ）', true],
  ['いつ生まれた？', '江戸時代にこの言葉が生まれた。', true],
  ['何年に生まれた？', '1995年、港の近くの小さな家に生まれた。', true],
  ['生年月日はいつですか？', '港町の生まれ。', false],
  ['いつ生まれましたか？', '北の町で生まれた。', false],
  ['生年月日は？', '生年月日：2000/01/02', true],
  ['どこで生まれた？', '北の町で生まれた。', true],
  ['最小値は？', '最大値は100。', false],
  ['最大値は？', '最小は2。', false],
  ['最小値は？', '制限はありません。', false],
  ['最大値は？', '上限は１００件です。', true],
  ['最小値は？', '下限は二件です。', true],
  ['上限は何件？', '10件までです。', true],
  ['上下限は？', '範囲は2〜10件です。', true],
  ['いつ生まれた？', '1990年に\n東京で生まれた。', true],
  ['上限は？', '上限は\r\n100件です。', true],
  ['下限は？', '下限は\n\n100件です。', false],
  ['最小値と最大値は？', '範囲は2〜10人です。', true],
  ['下限を変更する方法は？', '設定画面で変更します。', true],
  ['最小値と最大値の差は？', '差は8。', true],
  ['最大の都市は？', '東京です。', true],
  ['いつ生まれた？', '首都の生まれ。師は山川（1880年 - 1950年）である。', false],
  ['いつ生まれたか分からない場合の手続きは？', '窓口に問い合わせます。', true],
  ['下限は？', '下限なし。', true],
  ['上限は？', '上限はありません。', true],
  ['最小値は？', '本日から最大10人。', false],
  ['最大値は？', '月末まで最小2人。', false],
  ['上限は？', '最低10件からです。', false],
  ['下限は？', '2件からです。', true],
  ['上限は？', '10件以下。', true],
  ['下限は？', '10件以上。', true],
  ['最大値は？', '最大値は不明です。', false],
  ['生年月日の提出期限は？', '今月までです。', true],
] as const;

const histories = cases.flatMap(([q, text, supports]) =>
  [false, true].flatMap((attachment) =>
    [false, true].map((lexical) => ({ q, text, supports, attachment, lexical })),
  ),
);

oracleProperty({
  id: 'hybrid-answer-evidence',
  owns: [
    'src/usecases/search.ts#semanticHits',
    'src/domain/embedding.ts#chunkChecker',
    'src/domain/answer-condition.ts',
  ],
  law: {
    statement:
      '出生時期や数値の上下限を問うとき、意味検索だけで見つけた節に答えの手がかりがなければ除く。全文一致とほかの問いは残す。',
    authority: '#253 の生年月日と出生地、最小値と最大値、言い換えと全文一致の扱い',
    limits:
      '表の問いと節について本文・添付、全文一致の有無を組み合わせる。正解そのものや検索索引は判定しない。',
  },
  histories,
  label: ({ q, text, attachment, lexical }) => `${q} ${text} 添付${attachment} 全文${lexical}`,
  model: ({ supports, lexical }) =>
    lexical ? [supports ? 'both' : 'fulltext'] : supports ? ['semantic'] : [],
  driver: async ({ q, text, attachment, lexical }, observe) => {
    const id = 'a';
    const base = { noteId: id, revision: 1, similarity: 0.91 };
    const hit: SemanticHit = attachment
      ? { ...base, attachment: { attachmentId: 'f', filename: '資料.pdf', text } }
      : {
          ...base,
          body: text,
          headings: [],
          chunk: { index: 0, start: 0, end: text.length, anchor: null },
        };
    const exact = { ...base, body: q, headings: [], attachments: [] };
    const deps = {
      notes: { findSummaries: async () => [{ id, revision: 1, title: '資料', status: 'normal' }] },
      search: { search: async () => ({ hits: lexical ? [exact] : [], next: null }) },
      semanticSearch: async () => ({
        minSimilarity: 0.82,
        embedder: {
          model: { name: 'test', revision: '1', dimensions: 1 },
          embed: async () => [[1]],
        },
        index: {
          generationBuiltAt: async () => new Date(0),
          search: async (query: SemanticQuery) => {
            const accepted =
              'attachment' in hit
                ? (query.supportsAnswer?.(text) ?? true)
                : chunkChecker({ title: '資料', body: text, headings: [] }, query)(hit.chunk);
            return accepted ? [hit] : [];
          },
        },
      }),
    } as unknown as Parameters<typeof searchNotesHybrid>[0];
    try {
      const page = await searchNotesHybrid(
        deps,
        { kind: 'session', userId: 'u', role: 'member' },
        {
          q,
          terms: [q],
          target: 'withAttachments',
          limit: 1,
        },
      );
      observe('結果', page.status === 'found' ? page.results.map((r) => r.foundBy) : page.status);
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) => differs('結果', '根拠', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '出生地だけの節を返す',
      history: { enumerated: 0 },
      law: '根拠',
      corrupt: () => [{ checkpoint: '結果', value: ['semantic'] }],
    },
    {
      name: '全文一致を消す',
      history: { enumerated: 1 },
      law: '根拠',
      corrupt: () => [{ checkpoint: '結果', value: [] }],
    },
  ],
});
