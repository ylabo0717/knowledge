// ページの中（page.evaluate）で動かす、デザインの決まりから外れたものを見つける関数。ほかの関数や変数は使えない。
// 書き方で分かる決まり（色・見出しの部品など）は lint が見る。ここでは、重なりや折り返しで変わり、描いてみないと分からないものを測る

/** 決めた大きさでない文字。段は globals.css の --text-*。小さな文字の中に小さな文字を入れると、比が重なって段の外の大きさになる */
export function offScaleText(): string[] {
  const probe = document.body.appendChild(document.createElement('span'));
  const steps = ['label', 'code', 'meta', 'body', 'lead', 'heading', 'title', 'display', 'emoji'];
  const sizes = [...steps, 'emoji-hero'].map((step) => {
    probe.style.fontSize = `var(--text-${step})`;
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
  const range = document.createRange();
  for (const button of document.querySelectorAll('.rounded-full:is(.min-h-10, .min-h-8)')) {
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
    const icons = [...button.querySelectorAll('svg')].filter((icon) => icon.checkVisibility());
    parts.push(...icons.map((icon) => icon.getBoundingClientRect()));
    if (parts.length === 0) continue;
    const least = Number.parseFloat(getComputedStyle(button).minHeight);
    // 下限を外して大きさを決め直したボタン（角に浮く「目次」）は、置いた所が決める
    if (least > 0 && textRows <= 1 && box.height > least + 1)
      found.push(`ボタン「${name}」の高さが ${Math.round(box.height)}px（決まりは ${least}px）`);
    const left = Math.min(...parts.map((part) => part.left)) - box.left;
    const right = box.right - Math.max(...parts.map((part) => part.right));
    const startsWithIcon = icons.some(
      (icon) => icon.getBoundingClientRect().left - box.left <= left + 1,
    );
    const iconOnly = startsWithIcon && textRows === 0;
    // アイコンで始まるボタンだけは、丸い端の中心に合わせるため、左を少し詰める
    const slack = startsWithIcon && !iconOnly ? 8 : 2;
    if (textRows <= 1 && (left > right + 2 || right > left + slack))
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

/** 一緒に見える主なボタン（青い塗り）が 2 つ以上あるページ。主役が 2 つあると、何をすればよいか分からない。ヘッダーの「書く」は、どの画面にもあるので数えない */
export function rivalPrimaries(): string[] {
  const names = [...document.querySelectorAll('main .bg-primary:is(a, button)')]
    .filter((button) => button.checkVisibility())
    .map((button) => button.textContent?.trim() || button.getAttribute('aria-label'));
  return names.length > 1 ? [`主なボタンが ${names.length} つある: ${names.join('、')}`] : [];
}
