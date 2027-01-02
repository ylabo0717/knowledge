import { readFileSync } from 'node:fs';

// デザインの決まりから外れたものを見つける関数。ページの中（page.evaluate）で動かすので、ほかの関数や変数は使えない。
// 書き方で分かる決まり（色・見出しの部品など）は lint が見る。ここでは、重なりや折り返しで変わり、描いてみないと分からないものを測る

/** 決めた文字の段の名前。本文だけの大きさ（--text-reading-*）は含めない */
export const textSteps = [
  ...new Set(
    readFileSync(new URL('../../web/app/globals.css', import.meta.url), 'utf8').match(
      /--text-(?!reading-)[a-z-]+(?=:)/g,
    ),
  ),
];

/** 決めた大きさでない文字。steps は globals.css の --text-* の名前（textSteps）。小さな文字の中に小さな文字を入れると、比が重なって段の外の大きさになる */
export function offScaleText(steps: string[]): string[] {
  const probe = document.body.appendChild(document.createElement('span'));
  const sizes = steps.map((step) => {
    probe.style.fontSize = `var(${step})`;
    return Number.parseFloat(getComputedStyle(probe).fontSize);
  });
  probe.remove();
  const found = new Map<string, string>();
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const element = texts.currentNode.parentElement;
    const text = texts.currentNode.textContent?.trim();
    // 本文は読む人が大きさを選び、エディターは本文に合わせるので、段の外になる
    if (!text || !element?.checkVisibility()) continue;
    if (element.closest('.sr-only, .note-body, .cm-editor, svg, script, style')) continue;
    const size = Number.parseFloat(getComputedStyle(element).fontSize);
    if (sizes.some((step) => Math.abs(step - size) < 0.1)) continue;
    found.set(size.toFixed(1), text.slice(0, 20));
  }
  return [...found].map(([size, text]) => `文字の大きさ ${size}px が、決めた段にない: 「${text}」`);
}

/**
 * 決めた高さでないボタンと、中身が左右どちらかに寄ったボタン（components/ui/button.tsx の buttonClass で作るもの。リンクと切り替えも含む）。
 * 名前が折り返したものは、高くてよい
 */
export function unevenButtons(): string[] {
  const found: string[] = [];
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  const range = document.createRange();
  const buttons = document.querySelectorAll('.rounded-full:is(.min-h-10, .min-h-8)');
  // ヘッダーかログインの欄に必ず 1 つある。クラスの名前を変えて何も測らなくなったら、ここで気づく
  if (buttons.length === 0) return ['大きさを測るボタンが 1 つもない'];
  for (const button of buttons) {
    if (!button.checkVisibility()) continue;
    const box = button.getBoundingClientRect();
    if (box.width === 0) continue;
    const name = button.textContent?.trim().slice(0, 20);
    const parts: DOMRect[] = [];
    let textRows = 0;
    const texts = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const parent = texts.currentNode.parentElement;
      // 読み上げだけの文字は 1px の枠に入れてある
      if (!parent?.checkVisibility() || getComputedStyle(parent).position === 'absolute') continue;
      range.selectNodeContents(texts.currentNode);
      const rects = [...range.getClientRects()].filter(({ width }) => width > 1);
      textRows = Math.max(textRows, new Set(rects.map(({ top }) => Math.round(top))).size);
      parts.push(...rects);
    }
    if (textRows > 1) continue;
    const icons = [...button.querySelectorAll('svg')]
      .filter((icon) => icon.checkVisibility())
      .map((icon) => icon.getBoundingClientRect());
    parts.push(...icons);
    if (parts.length === 0) continue;
    const least = Number.parseFloat(getComputedStyle(button).minHeight);
    // 下限を外して大きさを決め直したボタン（角に浮く「目次」）は、置いた所が決める。文字を拡大したときは、伸びてよい
    if (rem === 16 && least > 0 && box.height > least + 1)
      found.push(`ボタン「${name}」の高さが ${Math.round(box.height)}px（決まりは ${least}px）`);
    const left = Math.min(...parts.map((part) => part.left)) - box.left;
    const right = box.right - Math.max(...parts.map((part) => part.right));
    const startsWithIcon = icons.some((icon) => icon.left - box.left <= left + 1);
    // アイコンで始まるボタンだけは、丸い端の中心に合わせるため、左を少し詰める
    const slack = startsWithIcon && textRows > 0 ? rem / 2 : 2;
    if (left > right + 2 || right > left + slack)
      found.push(
        `ボタン「${name}」の中身が片側に寄る（左 ${Math.round(left)}px、右 ${Math.round(right)}px）`,
      );
  }
  return found;
}

/** ボタンと並べたときに高さがそろわない 1 行の入力欄（components/ui の input・select・combobox）。選んだ名前が折り返した選択欄は、高くてよい */
export function unevenFields(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      'input.rounded-control, button.rounded-control[role="combobox"]',
    ),
  ]
    .filter((field) => {
      const least = Number.parseFloat(getComputedStyle(field).minHeight);
      const height = field.offsetHeight;
      return (
        field.checkVisibility() && (least < 40 || (field.matches('input') && height > least + 1))
      );
    })
    .map((field) => {
      const name =
        field.getAttribute('aria-label') ?? (field as HTMLInputElement).labels?.[0]?.textContent;
      return `入力欄「${name?.trim().slice(0, 20)}」の高さが ${field.offsetHeight}px（決まりは入力欄もボタンも同じ高さ）`;
    });
}

/**
 * 一緒に見える主なボタン（青い塗り）が 2 つ以上あるページ。主役が 2 つあると、何をすればよいか分からない。ヘッダーの「書く」は、どの画面にもあるので数えない。
 * ダイアログかポップオーバー（リンクの下見など）が開いている間は、フォーカスがその中にあるので、中だけを数える
 */
export function rivalPrimaries(): string[] {
  const opened = [...document.querySelectorAll('[role=dialog], [role=alertdialog]')]
    .filter((panel) => panel.checkVisibility())
    .at(-1);
  const names = [
    ...((opened ?? document.querySelector('main'))?.querySelectorAll('.bg-primary:is(a, button)') ??
      []),
  ]
    .filter((button) => button.checkVisibility())
    .map((button) => button.textContent?.trim() || button.getAttribute('aria-label'));
  return names.length > 1 ? [`主なボタンが ${names.length} つある: ${names.join('、')}`] : [];
}

/**
 * 重なって、どちらかが押しにくいボタンと入力欄。項目名の横の「?」が、狭い列から隣の欄へはみ出したときなど。ページは横にはみ出さないので、はみ出しの検査では分からない。
 * 欄の中に置くボタン（検索のアイコンなど）と、画面に貼り付けて本文の上に浮かせるものは、重なっていてよい
 */
export function overlappingControls(): string[] {
  const controls = [...document.querySelectorAll('main :is(button, input, select, textarea)')]
    .filter((control) => {
      if (!control.checkVisibility()) return false;
      for (let box: Element | null = control; box; box = box.parentElement)
        if (/fixed|sticky/.test(getComputedStyle(box).position)) return false;
      return true;
    })
    .map((control) => ({ control, box: control.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 1 && box.height > 1);
  const name = (control: Element) =>
    `「${(control.getAttribute('aria-label') ?? (control.textContent?.trim() || control.getAttribute('name') || control.tagName)).slice(0, 20)}」`;
  const inside = (a: DOMRect, b: DOMRect) =>
    a.left >= b.left - 1 &&
    a.right <= b.right + 1 &&
    a.top >= b.top - 1 &&
    a.bottom <= b.bottom + 1;
  return controls.flatMap((a, index) =>
    controls
      .slice(index + 1)
      .filter(
        (b) =>
          Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 1 &&
          Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 1 &&
          !inside(a.box, b.box) &&
          !inside(b.box, a.box),
      )
      .map((b) => `${name(a.control)}と${name(b.control)}が重なる`),
  );
}

/**
 * 数を右にそろえる表で、同じ行のほかの数と高さか右端がずれた数。数をリンクにして、押しやすい大きさに広げたときなど。
 * 幅や言語ではずれず、指で使う端末だけでずれることがある
 */
export function unevenNumbers(): string[] {
  const range = document.createRange();
  return [...document.querySelectorAll('main tr')].flatMap((row) => {
    const numbers = [...row.querySelectorAll('td')]
      .filter((cell) => cell.checkVisibility() && getComputedStyle(cell).textAlign === 'right')
      .flatMap((cell) => {
        // 単位などが続いて、文字が分かれていることがある
        const rects: DOMRect[] = [];
        const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
          range.selectNodeContents(texts.currentNode);
          rects.push(...range.getClientRects());
        }
        if (rects.length === 0) return [];
        const top = Math.min(...rects.map((rect) => rect.top));
        const right = Math.max(...rects.map((rect) => rect.right));
        const edge =
          cell.getBoundingClientRect().right -
          Number.parseFloat(getComputedStyle(cell).paddingRight);
        return [{ name: cell.textContent, top, gap: edge - right }];
      });
    const line = Math.min(...numbers.map(({ top }) => top));
    return numbers
      .filter(({ top, gap }) => top > line + 1 || Math.abs(gap) > 1)
      .map(
        ({ name, top, gap }) =>
          `表の数「${name}」が同じ行の数とずれる（下へ ${Math.round(top - line)}px、右端から ${Math.round(gap)}px）`,
      );
  });
}

/** 横に送る表の左に固定した列のうち、後ろの地と色が違い、その列だけが浮いて見えるもの。見出しの行は、もともと色が付いている */
export function offColorPins(): string[] {
  const colorOf = (element: Element | null): string => {
    if (element === null) return 'rgb(255, 255, 255)';
    const { backgroundColor } = getComputedStyle(element);
    return backgroundColor === 'rgba(0, 0, 0, 0)'
      ? colorOf(element.parentElement)
      : backgroundColor;
  };
  return [...document.querySelectorAll('table[data-pin-first] td:first-child')]
    .filter((cell) => cell.checkVisibility() && colorOf(cell) !== colorOf(cell.parentElement))
    .map(
      (cell) =>
        `固定した列「${cell.textContent?.trim().slice(0, 20)}」の色が、後ろの地と違う: ${colorOf(cell)}`,
    );
}
