import icon from './icon.svg';

/** 画面の真ん中に出す knowledge の印。入口の画面と、ページが見つからないときに、見出しの上へ置く */
export function AppMark() {
  // biome-ignore lint/performance/noImgElement: 小さな SVG で、next/image で縮める意味がない
  return <img src={icon.src} alt="" className="size-16" />;
}
