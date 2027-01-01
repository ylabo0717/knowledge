'use client';

import { LINK_PREVIEW_MAX } from '@knowledge/contract';
import { type Locale, useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import type { Words } from '../../../i18n/words';
import { browserApi, type LinkPreview } from '../../../lib/api';
import { readBodyText } from '../../../lib/body-quote';
import { diagramSize } from '../../../lib/diagram-image';
import { hiddenSides, pinsFirstColumn } from '../../../lib/scroll-area';
import { BodyHtml } from '../../body-html';
import { FigureZoom, type ZoomTarget } from './figure-zoom';
import { LinkPreviewPopover, type PreviewTarget } from './link-preview';

/**
 * 読む画面の本文。公開時に変換して保存した HTML（変換も無害化も API が公開時に済ませたもの）を出し、読む画面で次を足す。
 * 公開時の変換は変えないので、前に公開したノートにもそのまま効く（公開し直さなくてよい）。
 * - 図（縦横の書いてある画像、読み込めた画像、Mermaid の図）に「拡大」のボタンを付け、押すと図を拡大するダイアログを開く。リンクのない画像は、画像を押しても開く。
 *   リンク付きの画像は、画像を押せばリンクへ移り、拡大はボタンでだけ開く。閉じたら「拡大」へフォーカスを戻し、図をもとの高さに見せる（前後の図へ移っていれば、最後に見た図を見せる）
 * - 本文の幅に収まらず横に送る領域（表・コード・数式）は、Tab で止まって矢印のキーで送れるようにし、続きのある側の端を薄くする。
 *   表は、項目名がそろった細い先頭列を左に固定する
 * - 内部リンクの後ろの「概要」（読む画面が読めたリンク先にだけ HTML に足したもの。lib/link-previews.ts）を押すと、
 *   previews（そのとき読む人の権限でまとめて取ったリンク先）からそのノートの下見を出す
 * 本文の中の資料をめくる操作は、ほかの本文と同じ BodyHtml が足す
 */
export function ReadingBody({
  id,
  html,
  lang,
  previews = [],
  headingLinks = false,
}: {
  id?: string;
  html: string;
  lang: Locale;
  previews?: LinkPreview[];
  /** 見出しのリンクのアイコンを出すか。押したときに写すのは heading-links.tsx なので、一緒に置くページだけが付ける */
  headingLinks?: boolean;
}) {
  const t = useTranslations('Figure');
  const cards = useTranslations('BodyCards');
  const locale = useLocale();
  const scrollId = useId();
  const body = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<ZoomTarget | null>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  // 押したときに読むので、描き直しで付け直さないよう ref に置く
  const previewsById = useRef(new Map<string, LinkPreview>());
  previewsById.current = new Map(previews.map((p) => [p.id, p]));
  // 拡大を開いたときの「拡大」のボタンと、その高さ。閉じたあと、図を同じ高さに見せる
  const openedAt = useRef<{ trigger: HTMLElement; top: number } | null>(null);

  // 読み上げに、押した「概要」の下見が開いているかを伝える（ボタンは HTML に書いたもので、部品のトリガーではない）
  useEffect(() => {
    if (preview === null || !previewOpen) return;
    preview.trigger.setAttribute('aria-expanded', 'true');
    return () => preview.trigger.setAttribute('aria-expanded', 'false');
  }, [preview, previewOpen]);

  // 画面に近づくまで読み込まない画像を、読み進めずに印刷しても空白にしない（Safari は印刷のときに読み込まない）
  useEffect(() => {
    const loadAll = () => {
      for (const img of body.current?.querySelectorAll('img') ?? [])
        img.setAttribute('loading', 'eager');
    };
    window.addEventListener('beforeprint', loadAll);
    return () => window.removeEventListener('beforeprint', loadAll);
  }, []);

  // 本文が変わると（公開し直した版を読み直したなど）HTML が入れ替わるので、付け直す
  // biome-ignore lint/correctness/useExhaustiveDependencies: html は付け直すきっかけで、副作用の中では DOM を読む
  useEffect(() => {
    const el = body.current;
    if (el === null) return;
    const stopFigures = addZoomButtons(el, t, locale);
    const stopAreas = watchScrollAreas(el, t, scrollId);
    // 図とボタンのクリックは、本文の中のどこで押されたかを見て拾う（HTML は保存したものなので、要素ごとに付けない）
    const onClick = (event: MouseEvent) => {
      const clicked = event.target instanceof Element ? event.target : null;
      if (clicked instanceof HTMLButtonElement && clicked.matches('.check-title')) {
        void checkTitle(clicked, cards);
        return;
      }
      const linkPreview = clicked && previewTargetOf(clicked, previewsById.current);
      if (linkPreview) {
        setPreview(linkPreview);
        setPreviewOpen(true);
        return;
      }
      const found = clicked && zoomTargetOf(clicked, t);
      if (found === null) return;
      event.preventDefault();
      const { trigger } = found;
      openedAt.current = { trigger, top: trigger.getBoundingClientRect().top };
      const all = zoomButtons(el);
      setTarget({ ...found, index: all.indexOf(trigger), count: all.length });
      setOpen(true);
    };
    el.addEventListener('click', onClick);
    // 本文の HTML は先に表示されるため、操作を受け付ける間だけ「確認」を有効にする。
    const checks = el.querySelectorAll<HTMLButtonElement>('button.check-title');
    for (const button of checks) button.disabled = false;
    return () => {
      for (const button of checks) button.disabled = true;
      stopFigures();
      stopAreas();
      el.removeEventListener('click', onClick);
    };
  }, [html, t, cards, locale, scrollId]);

  // 画像はあとから読み込めて「拡大」が増えることがあるので、移るたびに数え直す
  const moveFigure = (by: -1 | 1) => {
    if (target === null || body.current === null) return;
    const all = zoomButtons(body.current);
    const at = all.indexOf(target.trigger);
    // 開いている間に本文が差し替わると、ボタンは別物になる。そのときは前に数えた位置から移る
    const index = (at === -1 ? target.index : at) + by;
    const button = all[index];
    const next = button && zoomTargetOf(button, t);
    if (next) setTarget({ ...next, index, count: all.length });
  };

  return (
    <>
      <BodyHtml
        ref={body}
        id={id}
        tabIndex={id ? -1 : undefined}
        className="note-body"
        lang={lang}
        data-heading-links={headingLinks || undefined}
        html={html}
      />
      {(['start', 'end', 'both'] as const).map((direction) => (
        <span hidden lang={locale} key={direction} id={`${scrollId}-${direction}`}>
          {t('scrollTable', { direction })}
        </span>
      ))}
      <LinkPreviewPopover target={preview} open={previewOpen} onOpenChange={setPreviewOpen} />
      <FigureZoom
        target={target}
        open={open}
        onOpenChange={setOpen}
        onMove={moveFigure}
        onClosed={() => {
          if (target === null || openedAt.current === null) return;
          const { trigger, top } = openedAt.current;
          // 開いている間に上の欄（コメントなど）が読み込まれて図の位置がずれても、開いたときと同じ高さに図を見せる
          if (target.trigger === trigger)
            window.scrollBy(0, trigger.getBoundingClientRect().top - top);
          else {
            const figure = target.trigger.closest('.figure-zoom, .mermaid');
            // 画面より縦に長い図は、フォーカスの戻る「拡大」と頭が見えるように上からそろえる
            const tall = figure !== null && figure.clientHeight > window.innerHeight;
            figure?.scrollIntoView({ block: tall ? 'start' : 'center' });
          }
        }}
      />
    </>
  );
}

/** 最初の照合に含まれなかった用語を、押したときの権限で1件だけ確かめる。 */
async function checkTitle(button: HTMLButtonElement, t: Words<'BodyCards'>) {
  const name = button.dataset.title;
  if (!name || button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  const result = await browserApi.notes.titleCandidates({ titles: [name] }).catch(() => null);
  button.removeAttribute('aria-busy');
  if (!button.isConnected) return;
  const focused = document.activeElement === button;
  if (!result) {
    const message = document.createElement('span');
    message.setAttribute('role', 'alert');
    message.textContent = t('checkFailed');
    const search = button.nextElementSibling;
    button.replaceWith(message);
    if (focused && search instanceof HTMLElement) search.focus();
    return;
  }
  const notes = result.notes.filter((note) => note.title === name);
  const links = notes.slice(0, LINK_PREVIEW_MAX).map((note) => {
    const link = document.createElement('a');
    link.href = `/notes/${note.id}`;
    link.textContent = notes.length === 1 ? t('openTitle', { name }) : `#${note.number}`;
    if (notes.length > 1) link.setAttribute('aria-label', `${name} #${note.number}`);
    return link;
  });
  if (!links.length) {
    const create = document.createElement('a');
    create.href = `/notes/new?title=${encodeURIComponent(name)}`;
    create.textContent = t('newTitle', { name });
    links.push(create);
  }
  button.replaceWith(
    links.length > 1 ? t('matchingTitles') : '',
    ...links.flatMap((link) => [' ', link]),
  );
  if (focused) links[0]?.focus();
}

/** 「拡大」のボタン。押すと図を拡大する */
const BUTTON = 'figure-zoom-button';

/** 画像のうち、拡大しないもの（カードとめくる資料の表紙と、見出しの中の画像。見出しの中にボタンを置かない） */
const NOT_FIGURE = '.file-card, .file-embed, .note-card, .link-card, :is(h1, h2, h3, h4, h5, h6)';

/**
 * 本文の図に「拡大」のボタンを付ける。小さな画像や 1 つのリンクに複数の画像があるときは、画像に重ねず下に置く。縦横の書いてある画像には、読み込みを待たずに付け、読み込めなくても外さない。
 * 縦横のない画像には、読み込めてから付ける。
 * 画像はボタンと一緒に入れ物（span.figure-zoom）で包み、リンク付きの画像はリンクごと包む（ボタンをリンクの中に入れない）。
 * Mermaid の図はコピーのボタンの並び（なければ図の箱）にボタンを足す。もう付けた図には付けない（開発中の副作用の 2 度の実行でも同じ形にする）。
 * 読み込みを待つのをやめる関数を返す
 */
function addZoomButtons(body: HTMLElement, t: Words<'Figure'>, locale: Locale): () => void {
  const stop = new AbortController();
  const wrap = (img: HTMLImageElement) => {
    const link = img.parentElement?.closest('a');
    const holder = link && body.contains(link) ? link : img;
    let wrapper = holder.parentElement;
    if (!wrapper?.classList.contains('figure-zoom')) {
      wrapper = document.createElement('span');
      wrapper.className = 'figure-zoom';
      holder.replaceWith(wrapper);
      wrapper.append(holder);
    }
    const images = [...wrapper.querySelectorAll('img')];
    const index = images.indexOf(img);
    if (wrapper.querySelector(`button[data-image="${index}"]`)) return;
    const label = img.alt
      ? t('enlargeNamed', { alt: img.alt })
      : images.length > 1
        ? t('enlargeNumbered', { number: index + 1 })
        : t('enlargeImage');
    const button = zoomButton(label, t, locale);
    button.dataset.image = String(index);
    if (images.length > 1) button.textContent = label;
    // あとから読み込めた画像のボタンも、画像と同じ順に並べる
    const later = [...wrapper.querySelectorAll<HTMLElement>('button[data-image]')].find(
      (other) => Number(other.dataset.image) > index,
    );
    wrapper.insertBefore(button, later ?? null);
    if (
      images.length > 1 ||
      (img.width || img.naturalWidth) < 100 ||
      (img.height || img.naturalHeight) < 60
    )
      wrapper.classList.add('figure-zoom-separate');
  };
  const wrapLoaded = (img: HTMLImageElement) => {
    if (img.naturalWidth > 0) wrap(img);
  };
  for (const img of body.querySelectorAll('img')) {
    if (img.closest(NOT_FIGURE)) continue;
    if (img.hasAttribute('width')) wrap(img);
    else if (img.complete) wrapLoaded(img);
    else img.addEventListener('load', () => wrapLoaded(img), { once: true, signal: stop.signal });
  }
  const diagrams = body.querySelectorAll('.mermaid:has(> svg)');
  for (const [index, box] of diagrams.entries()) {
    // コピーのボタンの並びの最後に置く（並びのない、前に公開した図は図の箱に置く）
    const actions = box.querySelector(':scope > .diagram-actions') ?? box;
    const number = index + 1;
    if (!actions.querySelector(`:scope > .${BUTTON}`))
      actions.append(zoomButton(t('enlargeFigure', { number }), t, locale));
  }
  return () => stop.abort();
}

/** 本文の図の「拡大」を、出てくる順に集める。折りたたみの中で見えていない図は数えない */
const zoomButtons = (body: HTMLElement) =>
  [...body.querySelectorAll<HTMLElement>(`.${BUTTON}`)].filter(
    (button) => button.closest('details:not([open])') === null,
  );

function zoomButton(label: string, t: Words<'Figure'>, locale: Locale): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = BUTTON;
  button.lang = locale;
  button.textContent = t('enlarge');
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-haspopup', 'dialog');
  return button;
}

/**
 * 画像の本体の縦横。小さくした写真も並べた画像（srcset）は、読み込んだ縦横が本体のものではないので、書いてある縦横（本体のもの）を使う。
 * ほかは読み込んだ縦横を使い、まだ読み込んでいなければ書いてある縦横を使う（「使い方」の写真には、画素の半分の縦横が書いてある）
 */
function originalSize(image: HTMLImageElement): { width: number; height: number } {
  const onlyOriginal = image.srcset === '';
  return {
    width: (onlyOriginal && image.naturalWidth) || Number(image.getAttribute('width')),
    height: (onlyOriginal && image.naturalHeight) || Number(image.getAttribute('height')),
  };
}

/**
 * 押された所（clicked）が図か「拡大」なら、拡大して見せる図。リンク付きの画像そのものはリンクに任せる（null）
 */
function zoomTargetOf(
  clicked: Element,
  t: Words<'Figure'>,
): Omit<ZoomTarget, 'index' | 'count'> | null {
  const button = clicked.closest<HTMLElement>(`.${BUTTON}`);
  const image =
    button?.parentElement?.querySelectorAll('img')[Number(button.dataset.image)] ??
    clicked.closest<HTMLImageElement>('.figure-zoom > img');
  const imageButton =
    button ?? image?.closest('.figure-zoom')?.querySelector<HTMLElement>(`:scope > .${BUTTON}`);
  if (image && imageButton) {
    return {
      trigger: imageButton,
      title: image.alt || t('image'),
      caption: image.closest('figure')?.querySelector('figcaption')?.textContent ?? null,
      natural: originalSize(image),
      figure: { kind: 'image', src: image.src, alt: image.alt },
    };
  }
  // Mermaid の図。図の中のリンクはリンクに任せる
  const box = (button ?? (clicked.closest('a') ? null : clicked.closest('svg')))?.closest(
    '.mermaid',
  );
  const svg = box?.querySelector<SVGSVGElement>(':scope > svg');
  const trigger = box?.querySelector<HTMLElement>(
    `:is(:scope, :scope > .diagram-actions) > .${BUTTON}`,
  );
  if (!svg || !trigger) return null;
  return {
    trigger,
    title: t('figure'),
    caption: null,
    natural: diagramSize(svg),
    figure: { kind: 'diagram', svg: svg.outerHTML },
  };
}

/** 押された所（clicked）が内部リンクの「概要」なら、下見を出すノートとリンクの行き先 */
function previewTargetOf(
  clicked: Element,
  previews: ReadonlyMap<string, LinkPreview>,
): PreviewTarget | null {
  const trigger = clicked.closest<HTMLElement>('.link-preview');
  const preview = previews.get(trigger?.dataset.noteId ?? '');
  if (!trigger || !preview) return null;
  // ボタンはリンクのすぐ後ろに置いてある。「開く」は本文に書いた行き先（節や版を指すクエリーも含む）へ移る
  const link = trigger.previousElementSibling;
  const href = link?.matches('a[href]') ? link.getAttribute('href') : null;
  return { trigger, href: href ?? `/notes/${preview.id}`, preview };
}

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
 * 横に送る領域を見張り、本文の幅に収まらないものを Tab で止まる領域（tabindex、表のほかは名前付きの region）にして、
 * 続きのある側（data-overflow に start・end）と、表なら先頭列を固定するか（data-pin-first）を付ける。
 * 右端の値も列と照らし合わせられるよう、表の名前（aria-label）に列見出しを並べ、続きの方向は画面の言語の説明（aria-describedby）で伝える。
 * 収まれば外す。画面の幅や字の読み込みで大きさが変わるたび、送るたびに付け直す。見張りをやめる関数を返す
 */
function watchScrollAreas(body: HTMLElement, t: Words<'Figure'>, scrollId: string): () => void {
  const areas = [...body.querySelectorAll<HTMLElement>(AREAS)];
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
        setAttr(area, 'role', overflowing ? 'region' : null);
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
