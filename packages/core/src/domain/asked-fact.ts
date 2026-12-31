/**
 * おすすめの検索（match が hybrid）の言葉が求めている事実と、それを節が書いているかの読み分け。
 * 意味の近さは話題の近さなので、「いつ生まれた？」に出生地だけを書いた節も近くなる。類似度の下限を上げると、正しいノートも外れる。
 * そこで、答えに必ず現れる書き方が決まっている事実だけを、言葉がはっきり尋ねているときに確かめ、その書き方のない節を使わない。
 * 誰が・何が答えかまでは見ないので、同じ種類の別の答えは残ることがある。種類や書き方を足すときは、公開データの評価
 * （scripts/search-benchmark）で、正しいノートが外れないことを確かめる
 */

/** 尋ねられる事実の種類。past は、過去の出来事の時期 */
type FactKind = 'birth' | 'death' | 'past' | 'area' | 'maximum' | 'minimum' | 'version';

/** 言葉が求めている事実。subject は、誰の・何の事実か（名前を分けた語）。対象を確かめない種類では空 */
export interface AskedFact {
  kind: FactKind;
  subject: string[];
}

/** 暦の年か時代。「2年後」のような長さは含めない */
const YEAR =
  '(?:(?<![0-9])[0-9]{3,4} ?年|(?:明治|大正|昭和|平成|令和) ?(?:[0-9]{1,2}|元) ?年|[〇一二三四五六七八九十]{2,4}年|(?<![0-9])[0-9]{4}[/.-][0-9]|世紀|年代|時代)';
/** 年か、「5月3日」のような月日。人の紹介では、年を省いて書くことがある */
const DATE = `(?:${YEAR}|[0-9]{1,2} ?月 ?[0-9]{1,2} ?日)`;
const HAS_DATE = new RegExp(DATE, 'u');
/** 出来事の時期を表す言葉。「漢代」「昨年」「4/1」「15:30」のように年のないものと、「v2.1 で直した」のような版も含める */
const TIME = `(?:${YEAR}|[0-9]{1,2} ?月|[0-9]{1,2}(?:[/:][0-9]{1,2}| ?時)|[月火水木金土日]曜|[0-9]\\.[0-9]|[一-龥]代|[昨去今本同翌前先][年月日週]|当[時初]|戦[前後中]|[春夏秋冬](?:に|の|頃)|[ァ-ヴー]紀)`;
/** 人の略歴の初めに書く、生まれた年と亡くなった年（「（1895年7月18日 - 1991年）」）。1 行の中だけを見る */
const LIFESPAN = new RegExp(`${YEAR}[^。\\n]{0,60}?[-–〜~—―‐−]`, 'u');

const MAXIMUM = '最大|最高|最長|最多';
const MINIMUM = '最小|最低|最短|最少';
/**
 * 値の上限か下限を尋ねているか。「最大」などは、値の名前（「最大文字数」）になっているときだけ読み、「日本で最大の湖」のような順位や、
 * 「上限を超えたとき」のような場面は読まない
 */
const asksLimit = (limit: string, most: string) =>
  new RegExp(
    `(?:(?:${limit}|${most})(?:値|数|容量|サイズ|文字|件|人|時間|日数|で?何|でどの|でいくつ)|${limit})(?:[^、。?をに]{0,20}|を教えて[^、。?]{0,6})\\??$`,
    'u',
  );

interface Fact {
  /** 言葉の終わりで、この事実を尋ねているか */
  asked: RegExp;
  /** 節がこの事実を書いているか。答えの書き方を狭く決めすぎると正しいノートが外れるので、迷う書き方は書いているとみなす */
  isWritten: (text: string) => boolean;
  /**
   * 節が対象の名前を書いているかも確かめるか。人や土地の名前は節にも同じ表記で現れるので、別の人の生年を外せる。
   * 出来事やソフトウェアは言い換えて書くことが多く、名前を求めると正しいノートが外れるので確かめない
   */
  named?: true;
}

/** 日付と event が同じ文にあるか、略歴の年があるか。label（表や一覧の項目名）があれば、日付がどこにあってもよい */
const dateOf = (event: string, label: string) => {
  const written = new RegExp(event, 'u');
  return (text: string) =>
    HAS_DATE.test(text) &&
    (text.includes(label) ||
      LIFESPAN.test(text) ||
      text.split(/[。\n]/u).some((sentence) => HAS_DATE.test(sentence) && written.test(sentence)));
};

const matches = (pattern: string) => {
  const written = new RegExp(pattern, 'iu');
  return (text: string) => written.test(text);
};

/** 同じ種類の反対の値だけを書いた節は使わない。どちらも書いていなければ、言い方が違うだけかもしれないので使う */
const notOnly = (opposite: string, own: string) => {
  const [isOpposite, isOwn] = [matches(opposite), matches(own)];
  return (text: string) => !isOpposite(text) || isOwn(text);
};

const WHEN = '(?:いつ|何年|何世紀)(?:ごろ|頃)?に?';
const END = '(?:です|でし(?:ょう|た))?か?\\?*$';

/** 生まれたか亡くなった日を尋ねているか。verb は「いつ」に続く形、past は「のは」に続く形、label は「生年」か「没年」 */
const asksDate = (verb: string, past: string, label: string) =>
  new RegExp(
    `${WHEN}(?:${verb})(?:まし)?[ただ]?(?:の|ん)?${END}|(?:${past})のは${WHEN}${END}|${label}(?:月日)?は?(?:${WHEN})?${END}`,
    'u',
  );

const FACTS: Record<FactKind, Fact> = {
  birth: {
    asked: asksDate('生まれ', '生まれた', '生年'),
    isWritten: dateOf('生まれ|誕生|生誕|出生|年生', '生年'),
    named: true,
  },
  death: {
    asked: asksDate(
      '死去し|死ん|死亡し|亡くなっ|亡くなり|没し',
      '死去した|死んだ|死亡した|亡くなった|没した',
      '没年',
    ),
    isWritten: dateOf('死|没|亡|逝|崩御|薨|殺|処刑|生涯', '没年'),
    named: true,
  },
  past: {
    asked: new RegExp(
      `[ただ]のは${WHEN}${END}|(?:いつ|何年|何月)(?!も|でも|まで|の間|間)[^、。?]{0,20}(?:た|だ|まし)(?:の|ん)?${END}`,
      'u',
    ),
    isWritten: matches(TIME),
  },
  area: {
    asked: new RegExp(`面積は?(?:どの?くらい|どれくらい|いくつ|何[^、。?]{0,10})?${END}`, 'u'),
    isWritten: matches('面積|平方|m2|ヘクタール|[0-9] ?(?:ha|坪|畳|m ?[×x])'),
    named: true,
  },
  maximum: {
    asked: asksLimit('上限', MAXIMUM),
    isWritten: notOnly(`下限|${MINIMUM}`, `上限|${MAXIMUM}|まで|以下|以内|未満|超`),
  },
  minimum: {
    asked: asksLimit('下限', MINIMUM),
    isWritten: notOnly(
      `上限|${MAXIMUM}`,
      `下限|${MINIMUM}|以上|少なくとも|[0-9][^、。\\n]{0,4}から`,
    ),
  },
  version: {
    asked: new RegExp(
      `(?:どの|何の|いくつの)(?:バージョン|版)[^、。?]{0,30}${END}|(?:バージョン|版)は(?:いくつ|どれ)?${END}`,
      'u',
    ),
    isWritten: matches(
      '[0-9]\\.[0-9x]|(?:バージョン|版|[a-z])[ .:]*[0-9]|[0-9] ?(?:系|以[上降]|版)|最新|LTS',
    ),
  },
};

/** 全角と半角の違いで読み違えないようにそろえる。書き方の一覧は、そろえたあとの文字だけを書く（㎡ は m2 になる） */
const normalized = (text: string) => text.normalize('NFKC');

/** 名前は「森 国久」のように空白を入れて書くことがあるので、空白を除いて比べる */
const compact = (text: string) => text.replaceAll(/\s/gu, '').toLowerCase();

/** 「〜はいつ生まれた」「〜の面積は」の、〜を語に分ける。続く漢字は、書き方の一部が違っても比べられるように 2 文字ずつに分ける */
function subjectOf(question: string): string[] {
  const [, name = ''] = /^(.+?)(?:は|が|の(?:総?面積|生年|没年))/u.exec(compact(question)) ?? [];
  return (name.match(/[一-龥々]+|[ァ-ヴー]+|[a-z0-9]+/gu) ?? []).flatMap((run) =>
    /^[一-龥々]{3,}$/u.test(run)
      ? Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2))
      : [run],
  );
}

/** 言葉が求めている事実。決まった書き方で答えられる事実を、言葉の終わりではっきり尋ねていなければ undefined */
export function askedFactOf(q: string): AskedFact | undefined {
  const question = normalized(q).trim();
  const kind = (Object.keys(FACTS) as FactKind[]).find((k) => FACTS[k].asked.test(question));
  return kind && { kind, subject: FACTS[kind].named ? subjectOf(question) : [] };
}

/**
 * 節の文字（題・見出し・ファイル名も入れる）が、求めている事実を書いているか。対象の名前は、略したり一部の表記が違ったりするので、
 * 分けた語の半分より多くあればよい
 */
export function writesFact({ kind, subject }: AskedFact, text: string): boolean {
  const written = normalized(text);
  const words = compact(written);
  const names = subject.filter((word) => words.includes(word)).length;
  return FACTS[kind].isWritten(written) && (subject.length === 0 || names * 2 > subject.length);
}
