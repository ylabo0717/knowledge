import type { Note } from './api';

/** 目次とリンクの読み上げ名、改訂後の候補で同じ節を選べるよう、目次から深い見出しを除く前に本文全体で同名の順番を振る。 */
export function headingLabels(names: string[]): string[] {
  const totals = new Map<string, number>();
  for (const name of names) totals.set(name, (totals.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return names.map((name) => {
    const total = totals.get(name);
    if (!total || total === 1) return name;
    const index = (seen.get(name) ?? 0) + 1;
    seen.set(name, index);
    return `${name} (${index}/${total})`;
  });
}

/** 目次の 1 項目。level はいちばん浅い見出しを 0 とした段（0〜2） */
export interface TocItem {
  anchor: string;
  text: string;
  level: number;
}

/** 目次に出す段の数。深い見出しまで並べると、目次が本文の写しになって探しにくい */
const TOC_LEVELS = 3;

/**
 * 公開中の版の見出しから目次を作る。いちばん浅い見出しから 3 段までを、本文の順に並べる。
 * 文字のない見出し（代わりの文字のない画像だけなど）は、項目が見えず名前もないので出さない。
 * 出せる項目が 1 つ以下なら（深い見出しを除いた後で数える）、目次を出しても飛ぶ先がないので空にする
 */
export function tocItems(all: Note['headings']): TocItem[] {
  const headings = all.filter((heading) => heading.text.trim() !== '');
  const top = Math.min(...headings.map((heading) => heading.depth));
  const labels = headingLabels(headings.map((h) => h.text));
  const items = headings.flatMap(({ anchor, text, depth }, i) =>
    depth < top + TOC_LEVELS ? [{ anchor, text: labels[i] ?? text, level: depth - top }] : [],
  );
  return items.length < 2 ? [] : items;
}

/** URL の節（`#アンカー`）の、書いたままの名前と戻した名前。# がないか空なら null */
function anchorsOf(hash: string): { raw: string; anchor: string } | null {
  const raw = hash.replace(/^#/, '');
  if (raw === '') return null;
  try {
    return { raw, anchor: decodeURIComponent(raw) };
  } catch {
    // 戻せない書き方は、書いたままの名前で探す
    return { raw, anchor: raw };
  }
}

/**
 * URL の節（`#アンカー`）がページにないときの、その節の名前（アンカーを戻したもの）。# がないか、指す要素があれば null。
 * hash は location.hash、has はその id の要素がページにあるか。共有された URL の見出しが、公開し直して変わったときに使う
 */
export function missingSection(hash: string, has: (id: string) => boolean): string | null {
  const anchors = anchorsOf(hash);
  if (anchors === null || has(anchors.raw) || has(anchors.anchor)) return null;
  return anchors.anchor;
}

/** URL の節（`#アンカー`）が指すページの要素の id。# がないか、指す要素がなければ null。hash と has は missingSection と同じ */
export function sectionTarget(hash: string, has: (id: string) => boolean): string | null {
  const anchors = anchorsOf(hash);
  if (anchors === null) return null;
  if (has(anchors.raw)) return anchors.raw;
  return has(anchors.anchor) ? anchors.anchor : null;
}

/**
 * いま読んでいる見出しを決める線の、画面の上からの位置。見えている所（top から bottom まで。上に残るヘッダーの下から画面の下まで）の上から 3 分の 1 にする。
 * 線が上すぎると、本文の終わり近くの見出しは目次から移っても線まで上がらず（それ以上スクロールできない）、押した項目が強まらない。
 * ヘッダーの分を除くのは、横向きのスマホのような低い画面でも、ヘッダーの下に止めた見出しを線より上にするため
 */
export function readingLine(top: number, bottom: number): number {
  return top + (bottom - top) / 3;
}

/**
 * いま読んでいる見出し。上端が線（view.line）より上にある見出しのうち、最後のもの。
 * 読む人が選んだ見出し（目次の項目・見出しのリンク・URL の節。selected）は、線まで上がらなくても画面に見えている間（上端が view.bottom より上）は、
 * いま読んでいる見出しにする。本文の終わり近くの短い節や、低い画面でヘッダーの下に止めた見出しは線まで上がらないので、選んだ項目と強める項目を食い違わせないため。
 * tops は本文の順に並んだ見出しの上端、view の位置も含めてどれも画面の上からの距離
 */
export function currentAnchor(
  tops: readonly { anchor: string; top: number }[],
  view: { line: number; bottom: number },
  selected?: string,
): string | undefined {
  const chosen = tops.find((heading) => heading.anchor === selected);
  if (chosen && chosen.top > view.line && chosen.top < view.bottom) return chosen.anchor;
  return tops.findLast((heading) => heading.top <= view.line)?.anchor;
}

/**
 * 読む人が選んだ見出し（目次の項目・URL の節・節へのリンクや続きからで移った先）を覚えて、いま読んでいる見出しを決める（currentAnchor）。
 * ページで 1 つだけ作り、目次で強める項目と読み位置の記録が同じ選んだ見出しを使う。
 * 見出しはアンカーではなく見出しそのもの（heading。画面では要素）で覚えるので、ほかのノートへ移って見出しが作り直されると、
 * 同じアンカーでも選んだ見出しにはしない。決めた見出しが選んだ見出しでなくなったら（画面から外れた・後の見出しが線を越えた）忘れる。
 * 選んだ見出しを測らなかったとき（目次に出さない深い見出しなど）は、決め方に関わらないので忘れない
 */
export function sectionSelection<H>() {
  let selected: H | undefined;
  return {
    select(heading: H | undefined) {
      selected = heading;
    },
    current(
      tops: readonly { anchor: string; heading: H; top: number }[],
      view: { line: number; bottom: number },
    ): string | undefined {
      const chosen =
        selected === undefined ? undefined : tops.find((top) => top.heading === selected)?.anchor;
      const next = currentAnchor(tops, view, chosen);
      if (chosen !== undefined && next !== chosen) selected = undefined;
      return next;
    },
  };
}

/**
 * 目次の欄（縦に送れる枠）を、いま読んでいる項目へ追従させる送り先（scrollTop）。項目が欄に見えていれば undefined（動かさない）、
 * 一部でも外れていれば、項目が欄の真ん中に来る位置（先頭より上には送らない）。
 * pane は欄の送り位置と見える高さ、item は欄の中身の先頭からの項目の位置と高さ
 */
export function followScroll(
  pane: { top: number; height: number },
  item: { top: number; height: number },
): number | undefined {
  if (item.top >= pane.top && item.top + item.height <= pane.top + pane.height) return undefined;
  return Math.max(0, item.top + item.height / 2 - pane.height / 2);
}
