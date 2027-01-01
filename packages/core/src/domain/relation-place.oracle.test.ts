import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteHeading } from './note.js';
import { relationPlacesIn } from './relation-place.js';

/** 節に書いた文。shown は読む画面に出る文字 */
const SENTENCES = [
  {
    name: 'ふつうの文',
    source: '共有ブランチでは revert を使う。',
    shown: '共有ブランチでは revert を使う。',
  },
  {
    name: '強調とコード',
    source: '**必ず** `git revert` を使う。',
    shown: '必ず git revert を使う。',
  },
  {
    name: 'リンク',
    source: '詳しくは [手順](https://example.com/a_b) を読む。',
    shown: '詳しくは 手順 を読む。',
  },
  {
    name: '行をまたぐ文',
    source: '共有ブランチでは\n  revert を使う。',
    shown: '共有ブランチでは revert を使う。',
  },
  {
    name: 'コードのブロック',
    source: '```\nrm *.log && ls *.txt\n```',
    shown: 'rm *.log && ls *.txt',
  },
  { name: '出ない文', source: '<!-- revert を使う。 -->', shown: null },
] as const;

/** 根拠の渡し方。原文のまま、画面の文字、節 A の文から「小さい節」の見出しまで、ほかの文、空 */
const QUOTES = ['原文', '画面', '次の見出しまで', 'ほかの文', '空'] as const;
/** 文のある節。小さい節は「節 A」の中にある */
const SECTIONS = ['先頭', '節 A', '小さい節', '節 B'] as const;
const ANCHOR = { 先頭: null, '節 A': 'a', 小さい節: 'a-1', '節 B': 'b', ない節: 'x' } as const;
const ASKED = ['先頭', '節 A', '小さい節', '節 B', 'ない節', '指さない'] as const;

interface Input {
  sentence: number;
  quote: (typeof QUOTES)[number];
  written: (typeof SECTIONS)[number];
  asked: (typeof ASKED)[number];
  /** 同じ文を、ほかの節にも書く */
  also?: (typeof SECTIONS)[number];
}
const histories: Input[] = SENTENCES.flatMap((_, sentence) =>
  // 画面に出ない文から次の見出しまでを写すと、見出しだけの根拠になる
  QUOTES.filter(
    (quote) => quote !== '次の見出しまで' || SENTENCES[sentence]?.shown != null,
  ).flatMap((quote) =>
    SECTIONS.flatMap((written) => [
      ...ASKED.map((asked) => ({ sentence, quote, written, asked })),
      ...SECTIONS.filter((also) => also !== written).flatMap((also) =>
        (['指さない', '小さい節'] as const).map((asked) => ({
          sentence,
          quote,
          written,
          asked,
          also,
        })),
      ),
    ]),
  ),
);

/** 節ごとの文から、本文と見出しを作る */
function noteOf(written: readonly (string | undefined)[], source: string) {
  const headings: NoteHeading[] = [];
  let body = '';
  for (const [name, depth] of [
    ['先頭', 0],
    ['節 A', 2],
    ['小さい節', 3],
    ['節 B', 2],
  ] as const) {
    const anchor = ANCHOR[name];
    if (anchor !== null) {
      headings.push({ depth, text: name, anchor, offset: body.length });
      body += `${'#'.repeat(depth)} ${name}\n\n`;
    }
    body += `${written.includes(name) ? source : 'べつの段落'}\n\n`;
  }
  return { body, headings };
}

oracleProperty({
  id: 'relation-place',
  owns: ['src/domain/relation-place.ts#relationPlacesIn', 'src/domain/markup.ts#markupBetween'],
  law: {
    statement:
      '根拠は、指した節（中の深い節を含む）の、読む画面に出る文字の中にあるときだけ見つかる。原文の Markdown で渡しても画面の文字で渡しても同じで、見つけた文は画面の文字にそろう。ほかの節にだけある文、画面に出ない文、ない節では見つからない。節を指さなければ、文がすぐ下にある節で見つかり、そうした節がいくつもあれば決めつけない。見出しをまたぐ文は、それを含む節を指したときだけ見つかる。',
    authority:
      'issue #247（根拠の変更や見出しの消失時は再照合し、曖昧になった関係を確定情報として返さない）',
    limits: '記法を外す決まりそのものは markup のテストで確かめる。',
  },
  histories,
  label: ({ sentence, quote, written, asked, also }) =>
    `${SENTENCES[sentence]?.name}（${written}${also ? `と${also}` : ''}）を ${quote} で ${asked} から`,
  model: ({ sentence, quote, written, asked, also }) => {
    const shown = SENTENCES[sentence]?.shown ?? null;
    const inside =
      asked === written || asked === also || (asked === '節 A' && written === '小さい節');
    if (shown === null || quote === 'ほかの文' || quote === '空') return 'not_found';
    if (quote === '次の見出しまで') {
      return asked === '節 A' && written === '節 A'
        ? { heading: { text: '節 A', anchor: 'a' }, text: `${shown} 小さい節` }
        : 'not_found';
    }
    if (asked !== '指さない' && !inside) return 'not_found';
    if (asked === '指さない' && also) return 'ambiguous';
    const name = asked === '指さない' ? written : asked;
    const anchor = ANCHOR[name];
    return { heading: anchor === null ? null : { text: name, anchor }, text: shown };
  },
  driver: ({ sentence, quote, written, asked, also }, observe) => {
    const { source, shown } = SENTENCES[sentence] ?? SENTENCES[0];
    const evidence = {
      原文: source,
      画面: shown ?? 'revert を使う。',
      次の見出しまで: `${source}\n\n### 小さい節`,
      ほかの文: 'merge を使う。',
      空: ' ',
    };
    try {
      const { find, locate } = relationPlacesIn(noteOf([written, also], source));
      const heading = asked === '指さない' ? undefined : ANCHOR[asked];
      const place = { heading, evidence: evidence[quote] };
      observe('1 度目', locate(place));
      // 同じ節を続けて調べても、付けたあとに節を指して確かめ直しても変わらない
      observe(
        '2 度目',
        heading === undefined ? locate(place) : (find({ ...place, heading }) ?? 'not_found'),
      );
    } catch (error) {
      observe('1 度目', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('1 度目', '節にある文だけ', trace[0]?.value, expected) ??
    differs('2 度目', '節にある文だけ', trace[1]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: 'ほかの節の文を根拠にする',
      history: { enumerated: 'ふつうの文（節 A）を 原文 で 節 B から' },
      law: '節にある文だけ',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: {
            heading: { text: '節 B', anchor: 'b' },
            text: '共有ブランチでは revert を使う。',
          },
        })),
    },
  ],
});
