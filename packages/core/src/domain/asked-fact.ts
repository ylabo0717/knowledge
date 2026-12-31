/**
 * おすすめの検索（match が hybrid）の言葉が求めている事実と、それを節が書いているかの読み分け。
 * 意味の近さは話題の近さなので、「いつ生まれた？」に出生地だけを書いた節も近くなる。類似度の下限を上げると、正しいノートも外れる。
 * そこで、言葉の終わりではっきり尋ねている事実について、その答えになり得る文字（日付なら数字など）がまったくない節だけを使わない。
 * 答えの書き方はいくらでもあるので、決まった書き方を求めず、迷えば書いているとみなす。何が答えかまでは見ないので、同じ話題の
 * 別の数字を書いた節は残る。種類を足すときは、公開データの評価（scripts/search-benchmark）で、正しいノートが外れないことを確かめる
 */

/** 尋ねられる事実の種類。past は、過去の出来事の時期 */
type FactKind = 'birth' | 'death' | 'past' | 'area' | 'maximum' | 'minimum' | 'version';

/** 言葉が求めている事実。subject は、誰の・何の事実か（subjectOf）。対象を確かめない種類では空 */
export interface AskedFact {
  kind: FactKind;
  subject: string[][];
}

/** 日付や時期になり得る文字。「漢代」「昨年」「春に」「3Q」「v2.1」のように、年月日のないものも含める */
const TIME =
  '(?:[0-9]{4}|[0-9] ?(?:[年月日時週世Q]|[かカヵケヶ箇]月|四半期)|[0-9][/:.][0-9]|FY ?[0-9]|Q[1-4]|[〇一二三四五六七八九十元][年月日]|世紀|年代|時代|[一-龥]代|[昨去今本同翌前先来次][年月日週回]|明日|当[時初]|戦[前後中]|[春夏秋冬](?:に|の|頃)|[月火水木金土日]曜|[ァ-ヴー]紀)';
/** 人の略歴の初めに書く、生まれた年と亡くなった年（「（1895年7月18日 - 1991年）」）。1 行の中だけを見る */
const LIFESPAN = '[0-9]{3,4}[^。\\n]{0,60}?[-–〜~—―‐−]';
/** 日付と event を続けて書いているか。見出しや表の項目名の下に日付だけを書くこともあるので、行はまたいでよい */
const dated = (event: string) =>
  new RegExp(`${LIFESPAN}|${TIME}[^。]{0,200}?(?:${event})|(?:${event})[^。]{0,200}?${TIME}`, 'u');

const MAXIMUM = '上限|最大(?!限)|最高|最長|最多';
const MINIMUM = '下限|最小(?!限)|最低(?!限)|最短|最少';

const END = '(?:です|でし(?:ょう|た))?か?\\?*$';
const WHEN = '(?:いつ|何年|何世紀)(?:ごろ|頃)?に?';
/** 項目の名前だけを挙げたか、その値を尋ねた終わり方（「〜は？」「〜はどれくらいですか」「〜を教えて」） */
const VALUE = `(?:(?:は|って)?(?:${WHEN}|いくつ|どの?くらい|どれくらい|どれ|何[^、。?]{0,10})?${END}|を教えて[^、。?]{0,6}\\??$)`;
/** ほかの項目と並べて尋ねた言葉（「上限と下限は？」）は、片方の答えだけの節も使うので読まない */
const ALONE = '(?<![とや・、,/&])';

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
  /** 節がこの事実を書いているか */
  written: RegExp;
  /** あれば、これに一致する節だけを written で確かめる。どちらも書いていない節は、言い方が違うだけかもしれないので使う */
  opposite?: RegExp;
  /**
   * 節が対象の名前を書いているかも確かめるか。人や土地の名前は節にも同じ表記で現れるので、別の人の生年を外せる。
   * 出来事やソフトウェアは言い換えて書くことが多く、名前を求めると正しいノートが外れるので確かめない
   */
  named?: true;
}

const FACTS: Record<FactKind, Fact> = {
  birth: {
    asked: asksDate('生まれ', '生まれた', '生年'),
    // 「サービスはいつ生まれた？」のように、人のほかにも使う
    written: dated('生まれ|誕生|生誕|出生|年生|生年|公開|発表|開始|始ま|設立|登場|リリース'),
    named: true,
  },
  death: {
    asked: asksDate(
      '死去し|死ん|死亡し|亡くなっ|亡くなり|没し',
      '死去した|死んだ|死亡した|亡くなった|没した',
      '没年',
    ),
    written: dated('死|没|亡|逝|崩御|薨|殺|処刑|生涯|命日|忌日|享年|最期'),
    named: true,
  },
  past: {
    asked: new RegExp(
      `[ただ]のは${WHEN}${END}|いつ(?!も|でも|まで|の間|間|だ|でし|に?なった)[^、。?]{0,20}(?:た|だ|まし)(?:の|ん)?${END}`,
      'u',
    ),
    written: new RegExp(TIME, 'u'),
  },
  area: {
    asked: new RegExp(`${ALONE}面積${VALUE}`, 'u'),
    written: /面積|広さ|平方|平米|m2|ヘクタール|アール|エーカー|[0-9] ?(?:ha|坪|畳|帖|m ?[×x])/iu,
    named: true,
  },
  maximum: {
    asked: asksLimit('上限', MAXIMUM),
    written: new RegExp(`${MAXIMUM}|まで|以下|以内|未満|超`, 'u'),
    opposite: new RegExp(MINIMUM, 'u'),
  },
  minimum: {
    asked: asksLimit('下限', MINIMUM),
    written: new RegExp(`${MINIMUM}|以上|少なくとも|[0-9][^、。\\n]{0,4}から`, 'u'),
    opposite: new RegExp(MAXIMUM, 'u'),
  },
  version: {
    asked: new RegExp(
      `(?:どの|何の|いくつの)バージョン[^、。?]{0,30}${END}|${ALONE}バージョン${VALUE}`,
      'u',
    ),
    written: /[0-9]|最新|LTS|latest/iu,
  },
};

/** 全角と半角の違いで読み違えないようにそろえる。書き方の一覧は、そろえたあとの文字だけを書く（㎡ は m2 になる） */
const normalized = (text: string) => text.normalize('NFKC');

/** 名前は「森 国久」のように空白を入れて書くことがあるので、空白を除いて比べる */
const compact = (text: string) => text.replaceAll(/\s/gu, '').toLowerCase();

/**
 * 「〜はいつ生まれた」「〜の面積は」の、〜を語に分ける。語ごとに、どれかが書いてあればその語を書いているとみなす文字を並べる。
 * 続く漢字は、名字か名前だけ（「信長」）でも、「都」などを省いてもよいように、2 文字ずつに分ける。
 * 「彼」「妻」のような 1 文字は、名前に言い換えて書くので確かめない
 */
function subjectOf(question: string): string[][] {
  const [, name = ''] =
    /^(.+?)(?:は|が|の(?:生年|没年|[^の]{0,6}面積))/u.exec(compact(question)) ?? [];
  // 「京都出身の作家の山田花子」のような説明は、節には書いていないことが多いので、最後の名前だけを見る
  const last = name.split(/[のでた、]/u).findLast((part) => part !== '') ?? '';
  return (last.match(/[一-龥々]{2,}|[ァ-ヴー]+|[a-z0-9]+/gu) ?? []).map((run) =>
    /^[一-龥々]{3,}$/u.test(run)
      ? Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2))
      : [run],
  );
}

/** 言葉が求めている事実。決まった事実を、言葉の終わりではっきり尋ねていなければ undefined */
export function askedFactOf(q: string): AskedFact | undefined {
  const question = normalized(q).trim();
  const kind = (Object.keys(FACTS) as FactKind[]).find((k) => FACTS[k].asked.test(question));
  return kind && { kind, subject: FACTS[kind].named ? subjectOf(question) : [] };
}

/**
 * 節の文字（題・見出し・ファイル名も入れる）が、求めている事実を書いているか。対象の名前は、略したり一部の表記が違ったりするので、
 * 語の半分があればよい
 */
export function writesFact({ kind, subject }: AskedFact, text: string): boolean {
  const { written, opposite } = FACTS[kind];
  const plain = normalized(text);
  const words = compact(plain);
  const names = subject.filter((word) => word.some((part) => words.includes(part))).length;
  return (written.test(plain) || opposite?.test(plain) === false) && names * 2 >= subject.length;
}
