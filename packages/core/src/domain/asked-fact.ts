/**
 * おすすめの検索（match が hybrid）の言葉が求めている事実と、それを節が書いているかの読み分け。
 * 意味の近さは話題の近さなので、「いつ生まれた？」に出生地だけを書いた節も近くなる。類似度の下限を上げると、正しいノートも外れる。
 * そこで、言葉の終わりではっきり尋ねている事実について、その答えになり得る文字（時期なら数字など）がまったくない節だけを使わない。
 * 答えの書き方はいくらでもあるので、決まった書き方を求めず、迷えば書いているとみなす。何が答えかまでは見ないので、同じ話題の
 * 別の数字を書いた節は残る。だれの、何の事実かも見ない。名前は言い換え・略し方・表記の違い（彼女、信長、米国）や親の見出しで書かれ、
 * 確かめると正しいノートが外れるわりに、公開データで減る候補は 2 割に満たなかった。
 * 種類を足すときは、公開データの評価（scripts/search-benchmark）で、正しいノートが外れないことを確かめる
 */

/** 尋ねられる事実。生まれた日、亡くなった日、過去の出来事の時期、面積、上限、下限、バージョン */
export type AskedFact = 'birth' | 'death' | 'past' | 'area' | 'maximum' | 'minimum' | 'version';

/** 時期になり得る文字。「漢代」「昨年」「数年前」「今朝」「v2」のように、年月日のないものも含める。「日本」の日は除く */
const TIME =
  '(?:[0-9年月週昨今翌朝夜昔春夏秋冬頃]|日(?!本)|おととい|きのう|世紀|時代|[一-龥]代|当[時初]|直[前後]|以[前降来]|最近|初|まだ|戦[前後中]|[ァ-ヴー]紀|明治|大正|昭和|平成|令和|江戸|January|February|March|April|May|June|July|August|September|October|November|December)';
/** 人の略歴の初めに書く、生まれた年と亡くなった年（「（1895年7月18日 - 1991年）」）か、生まれた年だけの括弧。1 行の中だけを見る */
const LIFESPAN = '[0-9]{3,4}[^。\\n]{0,60}?[-–〜~—―‐−]|\\([^)\\n]*[0-9]{3,4}';
/** 時期と event を続けて書いているか。見出しや表の項目名の下に日付だけを書くこともあるので、行はまたいでよい */
const dated = (event: string) =>
  new RegExp(`${LIFESPAN}|${TIME}[^。]{0,200}?(?:${event})|(?:${event})[^。]{0,200}?${TIME}`, 'iu');

const MAXIMUM = '上限|最大(?!限)|最高|最長|最多';
const MINIMUM = '下限|最小(?!限)|最低(?!限)|最短|最少';
const MAXIMUM_WORD = new RegExp(MAXIMUM, 'u');
const MINIMUM_WORD = new RegExp(MINIMUM, 'u');
/** 反対の値を書いた語句の、初めの数まで（「下限は 1」KB） */
const phrases = (words: string) => new RegExp(`(?:${words})[^。、\\n0-9]{0,20}[0-9.,]*`, 'gu');
const MAXIMUM_PHRASES = phrases(MAXIMUM);
const MINIMUM_PHRASES = phrases(MINIMUM);
/** 反対の値だけを書いた文字ではないか。尋ねた値の言葉があるか、反対の値の語句がないか、それを除いても数か「無制限」などが残れば使う */
function limited(text: string, wanted: RegExp, opposite: RegExp): boolean {
  const rest = text.replaceAll(opposite, '');
  return wanted.test(text) || rest === text || /制限|[0-9一二三四五六七八九十百千万]/u.test(rest);
}

const END = '(?:です|でし(?:ょう|た))?か?\\?*$';
const WHEN = '(?:いつ|何年|何世紀)(?:ごろ|頃)?に?';
/** 項目の名前だけを挙げたか、その値を尋ねた終わり方（「〜は？」「〜はどれくらいですか」「〜を教えて」） */
const VALUE = `(?:(?:は|って)?(?:${WHEN}|いくつ|どの?くらい|どれくらい|どれ|何[^、。?]{0,10})?${END}|を教えて[^、。?]{0,6}\\??$)`;
/** ほかの項目と並べて尋ねた言葉（「名前と生年月日は？」）は、片方の答えだけの節も使うので読まない */
const ALONE = '(?<![とやか・、,/&]|および|及び|または|又は|ならびに)';

/** 「最大」などは、値の名前（「最大文字数」）になっているときだけ読み、「日本で最大の湖」のような順位は読まない */
const asksLimit = (limit: string, words: string) =>
  new RegExp(
    `${ALONE}(?:(?:${words})(?:値|数|容量|サイズ|文字数?|件数|人数|時間|日数)|${limit}値?)${VALUE}|(?:${words})で?(?:何|どの|いくつ)[^、。?]{0,20}\\??$`,
    'u',
  );

/** 生まれたか亡くなった日を尋ねているか。verb は「いつ」に続く形、past は「のは」に続く形、label は「生年」か「没年」 */
const asksDate = (verb: string, past: string, label: string) =>
  new RegExp(
    `${WHEN}(?:${verb})(?:まし)?[ただ]?(?:の|ん)?${END}|(?:${past})のは${WHEN}${END}|${ALONE}${label}(?:月日)?${VALUE}`,
    'u',
  );

interface Fact {
  /** 言葉の終わりで、この事実を尋ねているか */
  asked: RegExp;
  /** この事実を指す言葉。2 つ以上の事実の言葉があれば、片方の答えだけの節も使うので、どちらも読まない */
  topic?: RegExp;
  /** 節がこの事実を書いているか */
  written: (text: string) => boolean;
}

/** 正規表現を、一致するかを調べる関数にする */
const has = (pattern: RegExp) => (text: string) => pattern.test(text);

const FACTS: Record<AskedFact, Fact> = {
  birth: {
    asked: asksDate('生まれ', '生まれた', '生年'),
    topic: /生まれ|生年/u,
    // 「サービスはいつ生まれた？」のように、人のほかにも使う
    written: has(
      dated(
        '生まれ|誕生|生誕|出生|年生|生年|公開|発[表足売明]|始[まめ]|創[業立設刊始]|開[業店設始発館校]|設立|成立|結成|建[国て設]|作[らっ成]|制作|導入|提供|稼働|立ち上|登場|リリース|born|birth|founded|established|created|started|launched|released',
      ),
    ),
  },
  death: {
    asked: asksDate(
      '死去し|死ん|死亡し|亡くなっ|亡くなり|没し',
      '死去した|死んだ|死亡した|亡くなった|没した',
      '没年',
    ),
    topic: /死|亡くな|没/u,
    written: has(
      dated(
        '死|没|亡|逝|崩御|薨|殺|処刑|他界|永眠|絶命|自害|切腹|討[たち]|入滅|遷化|息を引|旅立|生涯|命日|忌日|享年|最期|died|dead|death|killed|passed',
      ),
    ),
  },
  past: {
    asked: new RegExp(
      `(?:た|[一-龥]んだ)のは${WHEN}${END}|いつ(?!も|か(?!ら)|からか|でも|まで|の間|間|だ|でし|に?なった)[^、。?]{0,20}(?:た|[一-龥]んだ|まし)(?:の|ん)?${END}`,
      'u',
    ),
    written: has(new RegExp(TIME, 'iu')),
  },
  area: {
    asked: new RegExp(`${ALONE}面積${VALUE}`, 'u'),
    topic: /面積/u,
    written: has(
      /面積|広さ|大きさ|平方|平米|m2|ヘクタール|アール|エーカー|area|sq|acre|hectare|[0-9] ?(?:ha|坪|畳|帖|メートル|m(?!b))/iu,
    ),
  },
  maximum: {
    asked: asksLimit('上限', MAXIMUM),
    topic: MAXIMUM_WORD,
    written: (text) => limited(text, MAXIMUM_WORD, MINIMUM_PHRASES),
  },
  minimum: {
    asked: asksLimit('下限', MINIMUM),
    topic: MINIMUM_WORD,
    written: (text) => limited(text, MINIMUM_WORD, MAXIMUM_PHRASES),
  },
  version: {
    asked: new RegExp(
      `(?:どの|何の|いくつの)バージョン[^、。?]{0,30}(?:か|\\?)\\?*$|${ALONE}バージョン${VALUE}`,
      'u',
    ),
    topic: /バージョン/u,
    written: has(/[0-9]|最新|安定|すべて|全|どの|以降|以上|LTS|latest|stable|any/iu),
  },
};

const KINDS = Object.keys(FACTS) as AskedFact[];

/** ほかのことも一緒に尋ねる言葉（「どこでいつ生まれた？」） */
const OTHER_QUESTION = /誰|だれ|どこ|なぜ|どうして|どうやって/u;
/** 時期と、ほかのことを一緒に尋ねる言葉（「いつ何を直した？」「どのバージョンでいつ廃止した？」）。片方の答えだけの節も使うので、どの事実とも読まない */
const WHEN_AND_WHAT =
  /^(?=.*(?:いつ|何年|何世紀)).*(?:何(?!年|世紀)|なに|いくつ|ど[のんうれちっ])/u;

/** 全角と半角の違いで読み違えないようにそろえる。書き方の一覧は、そろえたあとの文字だけを書く（㎡ は m2、（ は ( になる） */
const normalized = (text: string) => text.normalize('NFKC');

/** 言葉が求めている事実。決まった事実を 1 つだけ、言葉の終わりではっきり尋ねていなければ undefined */
export function askedFactOf(q: string): AskedFact | undefined {
  const question = normalized(q).trim();
  if (OTHER_QUESTION.test(question) || WHEN_AND_WHAT.test(question)) return undefined;
  if (KINDS.filter((kind) => FACTS[kind].topic?.test(question)).length > 1) return undefined;
  return KINDS.find((kind) => FACTS[kind].asked.test(question));
}

/** 節の文字（題・見出し・ファイル名も入れる）が、求めている事実を書いているか */
export function writesFact(fact: AskedFact, text: string): boolean {
  return FACTS[fact].written(normalized(text));
}
