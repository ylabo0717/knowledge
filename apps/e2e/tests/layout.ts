// ページの中（page.evaluate）で動かす、はみ出しを見つける関数。ほかの関数や変数は使えない

/** 画面の外へはみ出して、ページを横に動かすもの。中で横に送れる枠に入っているものは数えない */
export function overflowing(): string[] {
  const { scrollWidth, clientWidth } = document.documentElement;
  if (scrollWidth <= clientWidth) return [];
  const clipped = (element: Element | null): boolean =>
    element !== null &&
    element !== document.body &&
    (getComputedStyle(element).overflowX !== 'visible' || clipped(element.parentElement));
  const wide = [...document.body.querySelectorAll('*')].filter(
    (element) =>
      element.getBoundingClientRect().right > clientWidth + 1 && !clipped(element.parentElement),
  );
  const names = wide.slice(-3).map((element) => element.outerHTML.slice(0, 160));
  return [`ページが ${scrollWidth}px に広がる: ${names.join(' / ')}`];
}

/** 開いたダイアログなどの、画面の外に出るものと、中を横に送らないと読めないもの。読み上げ専用の文字（.sr-only）は画面に出ないので数えない。横に送ってよいのは本文の表とコードと、1 行の入力欄だけ */
export function overflowingPanels(): string[] {
  const panels = [...document.querySelectorAll('[role=dialog], [role=alertdialog]')];
  return panels
    .filter((panel) => panel.checkVisibility())
    .flatMap((panel) => [
      panel,
      ...panel.querySelectorAll('*:not(.note-body *, .sr-only *, input)'),
    ])
    .filter((element) => {
      const { left, right, width } = element.getBoundingClientRect();
      const { overflowX, textOverflow } = getComputedStyle(element);
      const outside = width > 0 && (left < -1 || right > document.documentElement.clientWidth + 1);
      const scrolls =
        element.clientWidth > 2 &&
        element.scrollWidth > element.clientWidth + 1 &&
        overflowX !== 'visible' &&
        textOverflow !== 'ellipsis';
      return outside || scrolls;
    })
    .slice(0, 3)
    .map((element) => `開いたものが横にはみ出す: ${element.outerHTML.slice(0, 160)}`);
}

/** すき間なく隣り合い、1 つの言葉のように見えるリンクとボタン。本文の中は数えない */
export function touching(): string[] {
  const controls = [
    ...document.querySelectorAll(
      ':is(main, [role=dialog], [role=alertdialog]) :is(a, button):not(.note-body *)',
    ),
  ]
    .filter((element) => element.checkVisibility() && element.textContent?.trim())
    .map((element) => ({ element, boxes: [...element.getClientRects()] }));
  return controls.slice(1).flatMap(({ element, boxes }, index) => {
    const before = controls[index];
    const [first] = boxes;
    const last = before?.boxes.at(-1);
    if (!before || !first || !last || before.element.contains(element)) return [];
    const sameLine = first.top < last.bottom && last.top < first.bottom;
    return sameLine && Math.abs(first.left - last.right) < 1
      ? [`「${before.element.textContent}」と「${element.textContent}」の間にすき間がない`]
      : [];
  });
}
