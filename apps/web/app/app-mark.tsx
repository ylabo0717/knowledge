import icon from './icon.svg';

/**
 * knowledge の印。大きさは置く所が決める。
 * タブのアイコンと同じファイル。絵を変えたら、ここから描き出した favicon.ico と apple-icon.png も作り直す
 */
export function AppMark({ className }: { className: string }) {
  // biome-ignore lint/performance/noImgElement: 小さな SVG で、next/image で縮める意味がない
  return <img src={icon.src} alt="" className={className} />;
}
