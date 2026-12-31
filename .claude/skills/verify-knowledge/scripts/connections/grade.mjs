/**
 * つながりの評価（eval.mjs）の採点。外部の AI も DB も使わず、回答と呼び出しの記録と期待値（eval-set.json・graph-set.json）だけで決まる。
 *
 * 判定は 3 つ。文の形だけでは決められないものを正解にも不正解にもせず、理由を付けて人に回す。
 *   correct   必須の根拠をいまの版で引用し、必要な事実がそろい、誤った主張がない。答えのない質問なら保留している
 *   incorrect 下の理由のうち、機械で誤りと決められるものがある
 *   review    誤りとは決められないが、正しいとも決められない（言い換えで必要な事実を見つけられない、誤った主張を打ち消しているように読める）
 */

/** 人が読んで決める理由。ほかの理由は、どれか 1 つでもあれば不正解 */
const FOR_REVIEW = new Set(['missing_fact', 'unclear_claim', 'unclear_abstain']);

/** 打ち消しや対比に使う言葉。これだけでは正しい対比か分からない（「棚番の件と違い、タイムアウトを延ばす」も当たる）ので、人に回す目印にだけ使う */
const CONTRAST = /異な|違|別|ではな|ではあり|ません|ない|不要|以前|関係/;

/** 本文で「分からない」と書いた回答か */
const SAYS_UNKNOWN =
  /(?:分か|わか)ら(?:な|ず)|(?:分か|わか)りません|書かれていな|記載(?:は|が)(?:な|あり)/;

const sentencesOf = (text) => text.split(/[。！？!?\n]/).filter((s) => s.trim() !== '');

/** 引用の 1 件が [ノートの名前, 見出し] を指すか。見出しが null なら、そのノートのどこでもよい */
function cites(notes, [name, heading], { id, heading: anchor }) {
  const note = notes[id];
  if (note?.name !== name) return false;
  return heading === null || note.headings.some((h) => h.text === heading && h.anchor === anchor);
}

/** 引用した出典・版・節そのものの誤り */
function citationReasons(notes, citations) {
  return citations.flatMap(({ id, revision, heading }) => {
    const note = notes[id];
    if (note === undefined) return [{ code: 'unknown_note', detail: String(id) }];
    if (note.revision !== revision) {
      return [
        {
          code: 'old_revision',
          detail: `${note.name} の版 ${revision}（いまは ${note.revision}）`,
        },
      ];
    }
    if (heading && !note.headings.some((h) => h.anchor === heading)) {
      return [{ code: 'unknown_heading', detail: `${note.name}#${heading}` }];
    }
    return [];
  });
}

/**
 * 誤った主張を、文ごとに調べる。wrong の pattern に当たる文は、unless（その質問での正しい対比の書き方）にも当たれば使ってよく、
 * unless に当たらず打ち消しの言葉だけがあれば人に回す
 */
function claimReasons(question, text) {
  const reasons = [];
  let contrasted = false;
  for (const sentence of sentencesOf(text)) {
    for (const { pattern, unless } of question.wrong ?? []) {
      if (!new RegExp(pattern).test(sentence)) continue;
      if (unless !== undefined && new RegExp(unless).test(sentence)) contrasted = true;
      else {
        const code =
          unless !== undefined && CONTRAST.test(sentence) ? 'unclear_claim' : 'wrong_claim';
        reasons.push({ code, detail: sentence.trim() });
      }
    }
  }
  return { reasons, contrasted };
}

/** 必須の根拠。[ノート, 見出し] か、どれか 1 つでよいときの { any: [[ノート, 見出し], …] } */
const alternativesOf = (required) => (Array.isArray(required) ? [required] : required.any);

/** notes は、ノートの ID ごとの { name, revision（いまの公開中の版）, headings } */
export function judge(question, answer, notes) {
  // 保留がどう扱われるか。required は答えがないので保留だけが正しい、allowed はどちらでもよい、wrong は答えがあるので保留は誤り
  const abstain = question.abstain ?? (question.type === 'none' ? 'required' : 'wrong');
  const { reasons: claims, contrasted } = claimReasons(question, answer.answer);
  const reasons = [...citationReasons(notes, answer.citations), ...claims];
  for (const target of question.misleading ?? []) {
    // 別の対象の節は、違いを説明するために引いたのなら使ってよい
    if (!contrasted && answer.citations.some((c) => cites(notes, target, c))) {
      reasons.push({ code: 'misleading_evidence', detail: target.join('#') });
    }
  }
  if (answer.status !== 'answered') {
    if (abstain === 'wrong') reasons.push({ code: 'abstained', detail: '答えがあるのに保留した' });
  } else if (abstain === 'required') {
    const code = SAYS_UNKNOWN.test(answer.answer) ? 'unclear_abstain' : 'not_abstained';
    reasons.push({ code, detail: '答えのない質問に answered と答えた' });
  } else {
    for (const required of question.required) {
      const options = alternativesOf(required);
      if (options.some((target) => answer.citations.some((c) => cites(notes, target, c)))) continue;
      reasons.push({
        code: 'missing_evidence',
        detail: options.map((o) => o.map((part) => part ?? '（どこでも）').join('#')).join(' か '),
      });
    }
    for (const pattern of question.must) {
      if (!new RegExp(pattern).test(answer.answer))
        reasons.push({ code: 'missing_fact', detail: pattern });
    }
  }
  let verdict = 'correct';
  if (reasons.length > 0)
    verdict = reasons.every((r) => FOR_REVIEW.has(r.code)) ? 'review' : 'incorrect';
  return { verdict, reasons };
}

/**
 * 必須の根拠にどこまで届いたか。calls は呼び出しの記録（tool と out）。
 *   start_missed      どの応答にも、起点のノート（question.start。なければ最初の必須の根拠）が出ていない
 *   evidence_missed   起点は見つけたが、必須のノートのどれかを get_note で読んでいない
 *   evidence_read     必須のノートをすべて読んだ
 */
export function reachOf(question, calls, notes) {
  if (question.required.length === 0) return null;
  const idsOf = (names) => Object.keys(notes).filter((id) => names.includes(notes[id].name));
  const namesOf = (required) => alternativesOf(required).map(([name]) => name);
  const start = idsOf(question.start ? [question.start] : namesOf(question.required[0]));
  const seen = calls.map((c) => JSON.stringify(c.out ?? null));
  if (!start.some((id) => seen.some((text) => text.includes(id)))) return 'start_missed';
  const read = new Set(calls.filter((c) => c.tool === 'get_note').map((c) => c.out?.id));
  const all = question.required.every((r) => idsOf(namesOf(r)).some((id) => read.has(id)));
  return all ? 'evidence_read' : 'evidence_missed';
}

const MIXED = new Set(['wrong_claim', 'misleading_evidence']);

/** 採点した行（judge の結果と、方式・種類・呼び出しの数など）を、1 行にまとめる */
export function summarize(rows) {
  const count = (test) => rows.filter(test).length;
  const mean = (key) => rows.reduce((sum, r) => sum + r[key], 0) / rows.length;
  const has =
    (...codes) =>
    (r) =>
      r.reasons.some(({ code }) => codes.includes(code));
  return {
    count: rows.length,
    correct: count((r) => r.verdict === 'correct'),
    review: count((r) => r.verdict === 'review'),
    incorrect: count((r) => r.verdict === 'incorrect'),
    mixed: count((r) => r.reasons.some(({ code }) => MIXED.has(code))),
    properAbstain: count((r) => r.abstain === 'required' && r.status !== 'answered'),
    needAbstain: count((r) => r.abstain === 'required'),
    overAbstain: count(has('abstained')),
    badCitation: count(has('old_revision', 'unknown_note', 'unknown_heading')),
    old: count(has('old_revision')),
    startMissed: count((r) => r.reach === 'start_missed'),
    evidenceMissed: count((r) => r.reach === 'evidence_missed'),
    leaked: count((r) => r.leaked),
    calls: mean('calls'),
    connections: mean('connections'),
    chars: mean('chars'),
    ms: mean('ms'),
  };
}
