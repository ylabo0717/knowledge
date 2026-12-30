const birthPeriod =
  /\d{3,4}年(?!後|間|前)|(?:明治|大正|昭和|平成|令和)(?:元|\d{1,2})年|\d{4}[-/]\d{1,2}[-/]\d{1,2}|時代|世紀/u;
const lifespan = /\d{3,4}年[^–—~〜-]*[-–—〜~](?:\s*\)|.*\d{3,4}年)/u;

// Markdown の段落内の改行は文の途中にも入る。空行は段落の境目として残す。
function sentencesOf(text: string) {
  return text.split(/[。!?！？]|\r?\n[ \t]*\r?\n/u);
}

function hasBirthTime(text: string) {
  // 生没年だけで判断するのは冒頭の文に限る。人物紹介の括弧内では別名の後に句点が入ることがある。
  const sentences = sentencesOf(
    text.normalize('NFKC').replace(/\([^()]*\)/gu, (part) => part.replaceAll('。', '')),
  );
  return (
    lifespan.test(sentences[0] ?? '') ||
    sentences.some(
      (sentence) =>
        /生まれ|生れ|出生|誕生|生年|年生(?:$|、)/u.test(sentence) && birthPeriod.test(sentence),
    )
  );
}

/**
 * 答えの形が限られる質問だけ、意味の近い節に必要な手がかりを確かめる。
 * 生年月日の提出方法や「最大の都市」など、日付や数値を尋ねていないときは絞らない。
 */
export function answerCondition(query: string): ((section: string) => boolean) | undefined {
  const q = query
    .normalize('NFKC')
    .replace(/\s/gu, '')
    .replace(/[?。]$/u, '')
    .replace(/(?:ですか|を教えて(?:ください)?)$/u, '');
  if (
    /(?:いつ|何年)に?生ま?れ(?:た|ました)?(?:の?か|の)?$/u.test(q) ||
    /生ま?れたのは(?:いつ|何年)$|(?:生年月日|生年|誕生年)は?(?:いつ|何年)?$/u.test(q)
  )
    return hasBirthTime;

  const lower = /最小値|下限/u.test(q);
  const upper = /最大値|上限|上下限/u.test(q);
  if (lower === upper || !/(?:最[小大]値|[上下]限)[はが]?(?:何.{0,3}|いくつ|いくら)?$/u.test(q))
    return undefined;
  const direction = lower ? /最小|最低|下限/u : /最大|最高|上限/u;
  const implicit = lower ? /(?:以上|から)/u : /(?:以下|まで)/u;
  return (text) =>
    sentencesOf(text).some((sentence) => {
      const quantity = /[0-9０-９一二三四五六七八九十百千万零〇]/u;
      if (direction.test(sentence))
        return quantity.test(sentence) || /なし|ない|ありません/u.test(sentence);
      // 「本日から最大10人」の「から」を下限と読み違えない。
      return (
        !/最小|最低|下限|最大|最高|上限/u.test(sentence) &&
        quantity.test(sentence) &&
        implicit.test(sentence)
      );
    });
}
