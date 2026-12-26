import type { Element, ElementContent, Root as HastRoot } from 'hast';
import { fromHtml } from 'hast-util-from-html';
import { type Schema, sanitize } from 'hast-util-sanitize';
import { PeleError, render } from 'pele';
import { visit } from 'unist-util-visit';

/**
 * Pele が描く図に使う要素と属性だけを許す一覧。図の SVG は本文の無害化の後に差し込むので、
 * 書いた人の文字が SVG に紛れても、ここで落とす（スクリプト・イベント・外へのリンクの書き方など）。
 * 色は style 属性の CSS 変数（--pele-*）で付くので、style は許す
 */
const SVG_SHAPE = [
  'className',
  'dataId',
  'fill',
  'fillOpacity',
  'stroke',
  'strokeDashArray',
  'strokeLineCap',
  'strokeLineJoin',
  'strokeWidth',
  'opacity',
  'transform',
  'style',
];
/** 文字の書式の属性 */
const TEXT_FORMAT = [
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontWeight',
  'textDecoration',
  'baselineShift',
];
const svgSchema: Schema = {
  allowComments: false,
  allowDoctypes: false,
  clobberPrefix: '',
  tagNames: [
    'svg',
    'g',
    'path',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'text',
    'tspan',
    'title',
    'desc',
    'a',
  ],
  attributes: {
    svg: [
      ...SVG_SHAPE,
      'xmlns',
      'viewBox',
      'width',
      'height',
      'x',
      'y',
      'role',
      'ariaRoleDescription',
      'ariaLabel',
      // accTitle・accDescr の題（title）と説明（desc）への結び付け。id は図ごとに付け直す（renumberIds）
      'ariaLabelledBy',
      'ariaDescribedBy',
      'dataIcon',
    ],
    g: [...SVG_SHAPE, 'fontSize', 'textAnchor'],
    path: [...SVG_SHAPE, 'd'],
    rect: [...SVG_SHAPE, 'x', 'y', 'width', 'height', 'rx', 'ry'],
    circle: [...SVG_SHAPE, 'cx', 'cy', 'r'],
    ellipse: [...SVG_SHAPE, 'cx', 'cy', 'rx', 'ry'],
    line: [...SVG_SHAPE, 'x1', 'y1', 'x2', 'y2'],
    polyline: [...SVG_SHAPE, 'points'],
    polygon: [...SVG_SHAPE, 'points'],
    // ラベルの書式（太字・斜体・下線・取り消し線・等幅・上付き・下付き）と、クラス図の抽象（斜体）・静的（下線）。
    // Pele はラベル全体が同じ書式なら text に、一部なら tspan に付けるので、どちらにも同じものを許す
    text: [...SVG_SHAPE, ...TEXT_FORMAT, 'x', 'y', 'dx', 'dy', 'textAnchor', 'xmlSpace'],
    tspan: [...SVG_SHAPE, ...TEXT_FORMAT, 'x', 'y', 'dx', 'dy'],
    title: ['id'],
    desc: ['id'],
    // Mermaid の click で付くリンク。スキームのある行き先は http(s) だけ（相対の URL は本文のリンクと同じく通る）
    a: ['href', 'rel'],
  },
  protocols: { href: ['http', 'https'] },
  required: {},
  strip: ['script', 'style', 'foreignObject'],
};

/** 図の SVG を要素の木にして無害化し、id を n 番目の図のものに付け直す */
function svgTree(svg: string, n: number): ElementContent[] {
  const tree = sanitize(fromHtml(svg, { fragment: true }), svgSchema) as HastRoot;
  renumberIds(tree, n);
  return tree.children.filter((child): child is Element => child.type === 'element');
}

/**
 * Pele は図ごとに同じ id（pele-title など）を付けるので、1 つのノートに図が 2 つあると id が重なる。
 * id と、それを指す aria-labelledby・aria-describedby を mermaid:{n}:… に付け直す
 */
function renumberIds(tree: HastRoot, n: number): void {
  // 「:」は見出しのアンカー（slugify）が残さない文字なので、見出しの id と重ならない
  const rename = (id: string | number) => `mermaid:${n}:${String(id).replace(/^pele-/, '')}`;
  visit(tree, 'element', (node: Element) => {
    const { id, ariaLabelledBy, ariaDescribedBy } = node.properties;
    if (typeof id === 'string') node.properties.id = rename(id);
    if (Array.isArray(ariaLabelledBy)) node.properties.ariaLabelledBy = ariaLabelledBy.map(rename);
    if (Array.isArray(ariaDescribedBy))
      node.properties.ariaDescribedBy = ariaDescribedBy.map(rename);
  });
}

/** 図の「画像をコピー」「ソースをコピー」。名前と、押したときの動きは画面が付ける（data-copy で写すものを分ける） */
const copyButtons = (): Element => ({
  type: 'element',
  tagName: 'div',
  properties: { className: ['diagram-actions'] },
  children: ['image', 'source'].map((copy) => ({
    type: 'element',
    tagName: 'button',
    properties: { type: 'button', className: ['diagram-copy'], dataCopy: copy },
    children: [],
  })),
});

/**
 * 言語を mermaid と書いたコードブロック（```mermaid）を、Pele（Obsidian の Mermaid の描画）で SVG の図にする。
 * 公開時の変換で描いて保存するので、読む画面ではスクリプトを動かさない。
 * 図の箱には書いたままの記述と、コピーのボタンを持たせる。
 * 描けない書き方なら、コードブロックを残してその上に、描けなかったことの印を置く（何行目かは data-line。文は画面が入れる）
 */
export function rehypeMermaid() {
  return (tree: HastRoot) => {
    /** このノートで描いた図の数（id を図ごとに分ける） */
    let drawn = 0;
    visit(tree, 'element', (node: Element, index, parent) => {
      if (node.tagName !== 'pre' || parent === undefined || index === undefined) return;
      const code = node.children.find(
        (child): child is Element => child.type === 'element' && child.tagName === 'code',
      );
      const className = code?.properties.className;
      if (
        code === undefined ||
        !Array.isArray(className) ||
        !className.includes('language-mermaid')
      )
        return;
      const source = code.children
        .map((child) => (child.type === 'text' ? child.value : ''))
        .join('');
      try {
        parent.children[index] = {
          type: 'element',
          tagName: 'div',
          // 書いたままの記述は「ソースをコピー」が写す
          properties: { className: ['mermaid'], dataSource: source.replace(/\n$/, '') },
          children: [...svgTree(render(source).svg, ++drawn), copyButtons()],
        };
      } catch (error) {
        if (!(error instanceof PeleError)) throw error;
        parent.children.splice(index, 0, {
          type: 'element',
          tagName: 'p',
          properties: {
            className: ['mermaid-error'],
            role: 'note',
            ...(error.line > 0 ? { dataLine: error.line } : {}),
          },
          children: [],
        });
        return index + 2;
      }
      return 'skip';
    });
  };
}
