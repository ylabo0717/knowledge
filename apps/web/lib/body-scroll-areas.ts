import type { Words } from '../i18n/words';
import { readBodyText } from './body-quote';
import { hiddenSides, pinsFirstColumn } from './scroll-area';

/** 横に送ることのある領域。表と、コード・数式・Mermaid の図の箱 */
const AREAS = 'table, pre, .katex-display, .mermaid';

/** 横に送れる表は列の見出しを、ほかの領域は中身の種類を読み上げる */
function areaLabel(area: HTMLElement, t: Words<'Figure'>): string | null {
  if (area instanceof HTMLTableElement) {
    const headings = [...area.querySelectorAll('thead th')]
      .map((cell) => readBodyText(cell).text.trim())
      .filter(Boolean);
    return headings.length ? headings.join(' ') : null;
  }
  if (area.matches('pre')) {
    const filename = area.previousElementSibling?.matches('.code-filename')
      ? area.previousElementSibling.textContent
      : null;
    return filename ? t('codeNamed', { filename }) : t('code');
  }
  return area.matches('.katex-display') ? t('math') : t('figure');
}

/**
 * 横に送る領域を見張り、本文の幅に収まらないものを Tab で止まる領域（tabindex、表のほかは名前付きの group）にして、
 * 続きのある側（data-overflow に start・end）と、表なら先頭列を固定するか（data-pin-first）を付ける。
 * 右端の値も列と照らし合わせられるよう、表の名前（aria-label）に列見出しを並べ、続きの方向は画面の言語の説明（aria-describedby）で伝える。
 * region にすると読み上げの目印（ランドマーク）になり、1 つのページに並ぶ本文・下書き・コメントのコードが、どれも同じ名前の目印になる。
 * 収まれば外す。画面の幅や字の読み込みで大きさが変わるたび、送るたびに付け直す。見張りをやめる関数を返す
 */
export function watchScrollAreas(
  body: HTMLElement,
  t: Words<'Figure'>,
  scrollId: string,
): () => void {
  const areas = [...body.querySelectorAll<HTMLElement>(AREAS)];
  if (areas.length === 0) return () => {};
  const updateDirection = (area: HTMLElement) => {
    const sides = hiddenSides(area);
    const overflowing = area.scrollWidth > area.clientWidth;
    setAttr(area, 'data-overflow', overflowing ? sides.join(' ') : null);
    if (area instanceof HTMLTableElement) {
      const direction = sides.length === 2 ? 'both' : sides[0];
      setAttr(
        area,
        'aria-describedby',
        overflowing && direction ? `${scrollId}-${direction}` : null,
      );
    }
    return overflowing;
  };
  const updateAll = () => {
    for (const area of areas) {
      const overflowing = updateDirection(area);
      setAttr(area, 'tabindex', overflowing ? '0' : null);
      setAttr(area, 'aria-label', overflowing ? areaLabel(area, t) : null);
      if (area instanceof HTMLTableElement) {
        const pinned = overflowing && pinsFirstColumn(firstColumn(area));
        setAttr(area, 'data-pin-first', pinned ? '' : null);
      } else {
        setAttr(area, 'role', overflowing ? 'group' : null);
      }
    }
  };
  const observer = new ResizeObserver(updateAll);
  const stop = new AbortController();
  for (const area of areas) {
    observer.observe(area);
    area.addEventListener('scroll', () => updateDirection(area), {
      passive: true,
      signal: stop.signal,
    });
  }
  // 字の読み込みで、領域の大きさを変えずに中身の幅だけが変わることがある
  void document.fonts.ready.then(() => {
    if (!stop.signal.aborted) updateAll();
  });
  return () => {
    observer.disconnect();
    stop.abort();
  };
}

/** 値が変わるときだけ属性を書き換える（null なら外す） */
function setAttr(el: Element, name: string, value: string | null) {
  if (el.getAttribute(name) === value) return;
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
}

/** 表の先頭列の幅と、本文の行の先頭のセルの文字 */
function firstColumn(table: HTMLTableElement) {
  return {
    viewWidth: table.clientWidth,
    firstColumnWidth: table.rows[0]?.cells[0]?.getBoundingClientRect().width ?? 0,
    labels: [...table.tBodies].flatMap((section) =>
      [...section.rows].map((row) => row.cells[0]?.textContent ?? ''),
    ),
  };
}
