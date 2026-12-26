import type { Size } from './figure-zoom';

/** 画像にするときの倍率。貼った先で拡大しても字がにじまないよう、図の元の大きさの 2 倍で描く */
const SCALE = 2;

/** 図（Mermaid の SVG）の元の大きさ。width・height がなければ viewBox、それもなければ見えている大きさ */
export function diagramSize(svg: SVGSVGElement): Size {
  const view = svg.viewBox.baseVal;
  return {
    width: svg.width.baseVal.value || view?.width || svg.getBoundingClientRect().width,
    height: svg.height.baseVal.value || view?.height || svg.getBoundingClientRect().height,
  };
}

/**
 * 本文の図を、見えているとおりの PNG にする。図の色と字は --pele-* の変数でページの CSS から付くが、
 * 画像の中ではページの CSS が効かないので、いまの値を図に書き込み、背景を図の背景の色で塗る
 */
export async function diagramPng(svg: SVGSVGElement): Promise<Blob> {
  const size = diagramSize(svg);
  const page = getComputedStyle(svg);
  const clone = svg.cloneNode(true) as SVGSVGElement;
  for (const [, name] of (svg.getAttribute('style') ?? '').matchAll(/var\((--pele-[\w-]+)/g)) {
    const value = name && page.getPropertyValue(name).trim();
    if (name && value) clone.style.setProperty(name, value);
  }
  // 本文の幅に合わせて縮める指定を外し、元の大きさで描く
  clone.style.removeProperty('max-width');
  clone.style.removeProperty('height');
  clone.setAttribute('width', String(size.width));
  clone.setAttribute('height', String(size.height));
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(size.width * SCALE);
  canvas.height = Math.ceil(size.height * SCALE);
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('図を画像にできませんでした');
  context.fillStyle = page.getPropertyValue('--pele-bg').trim() || 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('図を画像にできませんでした'))),
      'image/png',
    ),
  );
}
