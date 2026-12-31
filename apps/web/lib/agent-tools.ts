import { withLf } from '@knowledge/contract';

/**
 * ブラウザーのエージェント（WebMCP）に画面を出すときの決まり。
 * UI SDK の呼び出しは components/ui/agent-tools.tsx に置き、ここには決まりだけを書く
 */

/**
 * この画面をエージェントに出すか。トークンの画面と、依頼を確かめる画面は出さない。
 * 秘密の値を受け取ったエージェントは、画面を閉じたあとも、その人の権限で API を使い続けられるため。
 * 依頼は、出したエージェントが自分で実行できると、本人が確かめたことにならないため
 */
export function exposesToAgents(pathname: string): boolean {
  return !/^\/(settings\/tokens|requests)(\/|$)/.test(pathname);
}

/**
 * エージェントが求めた操作を通すか。確認の印（data-agent-confirm）のある操作は、印の文を人に見せて答えを待つ。
 * ノートの本文に仕込まれた指示に乗せられたエージェントが、他人に見えるものを勝手に変えないようにする
 */
export function allowStep(
  step: { confirm?: string },
  ask: (sentence: string) => Promise<boolean>,
): boolean | Promise<boolean> {
  return step.confirm === undefined ? true : ask(step.confirm);
}

/**
 * 確認のダイアログが閉じたときの returnValue（「許可する」なら 'allow'、「許可しない」や Esc ならない）を、人の答えにする。
 * 答えずに閉じたのがエージェントに出さない画面へ移ったせいなら、閉じたのは人ではなく画面なので、「人が断った」と届かないよう誤りを投げる
 */
export function answerOf(returnValue: string | undefined, pathname: string): boolean {
  if (returnValue === undefined && !exposesToAgents(pathname)) {
    throw new Error(
      'エージェントに出さない画面へ移ったため、人に聞くのをやめ、この手順を動かさなかった。',
    );
  }
  return returnValue === 'allow';
}

/** 2 つの単位で 1 文字になる絵文字など（サロゲートペア）の、前半と後半 */
const HIGH_SURROGATE = /[\uD800-\uDBFF]/;
const LOW_SURROGATE = /[\uDC00-\uDFFF]/;

/** 本文の from〜to を insert に替える書き換え */
interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/**
 * before を after にする最小の 1 つの書き換え。同じなら null。
 * 絵文字の前半か後半だけが同じでも、文字の途中では区切らない（画像の場所がそこへ動くと、画像が絵文字の間に入る）
 */
function textChange(before: string, after: string): TextEdit | null {
  if (before === after) return null;
  let start = 0;
  const shorter = Math.min(before.length, after.length);
  while (start < shorter && before[start] === after[start]) start += 1;
  if (HIGH_SURROGATE.test(before[start - 1] ?? '')) start -= 1;
  let end = 0;
  while (
    end < shorter - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end += 1;
  }
  if (LOW_SURROGATE.test(before[before.length - end] ?? '')) end -= 1;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

/**
 * before を after にする書き換え。離れた所がいくつも変わっていれば、間の変わっていない行を残して分ける。同じなら空。
 * エージェントやほかの画面や「表を編集」が本文を書き換えたとき、変わった所だけをエディターに入れる。本文の場所を覚えているもの
 * （人のカーソル、待っている添付、開いているダイアログ）の上と下が両方変わっても、その場所を失わないようにする
 */
export function textChanges(before: string, after: string): TextEdit[] {
  if (before === after) return [];
  const edits: TextEdit[] = [];
  let from = 0;
  let next = 0;
  const upTo = (to: number, nextTo: number) => {
    const change = textChange(before.slice(from, to), after.slice(next, nextTo));
    if (change !== null) {
      edits.push({ ...change, from: from + change.from, to: from + change.to });
    }
  };
  for (const kept of keptLines(before, after)) {
    upTo(kept.before, kept.after);
    from = kept.before + kept.length;
    next = kept.after + kept.length;
  }
  upTo(before.length, after.length);
  return edits;
}

interface KeptLine {
  before: number;
  after: number;
  length: number;
  /** 並びの 1 つ前の行 */
  previous: KeptLine | undefined;
}

/** before と after のどちらにも 1 回だけ出る行のうち、同じ順に並ぶいちばん長い並び。長い本文でも行の数にほぼ比例する手間で済む */
function keptLines(before: string, after: string): KeptLine[] {
  const places = uniqueLines(after);
  /** 長さ i + 1 の並びのうち、最後の行の after での位置がいちばん手前のものの、最後の行 */
  const tails: KeptLine[] = [];
  for (const [text, at] of uniqueLines(before)) {
    const place = places.get(text);
    if (place === undefined) continue;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((tails[middle]?.after ?? place) < place) low = middle + 1;
      else high = middle;
    }
    tails[low] = { before: at, after: place, length: text.length, previous: tails[low - 1] };
  }
  const kept: KeptLine[] = [];
  for (let line = tails.at(-1); line !== undefined; line = line.previous) kept.push(line);
  return kept.reverse();
}

/** text に 1 回だけ出る行と、その位置。書いてある順 */
function uniqueLines(text: string): Map<string, number> {
  const places = new Map<string, number>();
  const repeated = new Set<string>();
  let at = 0;
  for (const line of text.split('\n')) {
    if (places.has(line)) repeated.add(line);
    places.set(line, at);
    at += line.length + 1;
  }
  for (const line of repeated) places.delete(line);
  return places;
}

/**
 * エージェントが本文を next に書き換えるときに入れる変更。変わらないなら空。
 * 読み取り専用（ゴミ箱へ移している最中など）なら入れずに誤りを投げ、エージェントに断ったと返す。
 * エディターは行を \n でつなぐので、next の改行（\r\n・\r）も \n にそろえてから比べる。
 * そろえないと一致の境目が \r と \n のあいだに来て、残った \r が余分な改行になる
 */
export function agentEdit(current: { text: string; readOnly: boolean }, next: string): TextEdit[] {
  const changes = textChanges(current.text, withLf(next));
  if (changes.length > 0 && current.readOnly) {
    throw new Error('本文はいま読み取り専用のため、変更できません。');
  }
  return changes;
}
