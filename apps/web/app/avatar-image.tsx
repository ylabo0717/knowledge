'use client';

import { useState } from 'react';

/**
 * アイコンの画像。頭文字の丸の上に重ねる。上げていない人は GET /avatars が 404 なので、読めなければ消して下の頭文字を見せる
 * （壊れた画像の印を出さないため。画面が動き出す前に読み終えていた場合も、ref で確かめる）。読めたら onShown を呼ぶ
 */
export function AvatarImage({
  src,
  onShown,
  onFailed,
}: {
  src: string;
  onFailed?: () => void;
  onShown?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  const fail = () => {
    setFailed(true);
    onFailed?.();
  };
  return (
    // biome-ignore lint/performance/noImgElement: 認証の Cookie で読む画像で、next/image の最適化は通せない
    <img
      src={src}
      alt=""
      loading="lazy"
      className="absolute inset-0 size-full object-cover"
      onError={fail}
      onLoad={onShown}
      ref={(img) => {
        if (!img?.complete) return;
        if (img.naturalWidth === 0) fail();
        else onShown?.();
      }}
    />
  );
}
