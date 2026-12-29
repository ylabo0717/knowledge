/** 添付の PNG と WebP のチャンクをたどる。画素の中の同じ並びはアニメーションの指定ではない。 */
export function animatedImage(type: string, bytes: Uint8Array): boolean {
  const png = type === 'image/png';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = png ? 8 : 12;
  while (pos + 8 <= bytes.length) {
    const tag = view.getUint32(png ? pos + 4 : pos);
    if (tag === (png ? 0x6163544c : 0x414e494d)) return true; // acTL / ANIM
    const size = view.getUint32(png ? pos : pos + 4, !png);
    // PNG は末尾に CRC、WebP は奇数バイトのときだけ詰め物を持つ。
    pos += 8 + size + (png ? 4 : size % 2);
  }
  return false;
}
