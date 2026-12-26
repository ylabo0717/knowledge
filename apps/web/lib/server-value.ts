import { useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * 画面を開き直した（リンクで移ってきた。push・replace）ときに、描く前に reset を呼ぶ。
 * cacheComponents では、離れたページが状態ごと隠れて残り（Activity）、開き直しても作り直されない。ページの中身はふつう
 * SteadyBoundary が作り直すので、作り直さないページ（keepsInput）に置く部品だけが使う。
 * 戻る・進むと、同じ画面のままの読み直し（router.refresh）では呼ばない
 */
export function useReopened(reset: () => void) {
  const { bfcacheId } = useRouter();
  const [opened, setOpened] = useState(bfcacheId);
  if (opened !== bfcacheId) {
    setOpened(bfcacheId);
    reset();
  }
}

/**
 * サーバーから届いた値（server。JSON で送れるもの）で始め、この画面の操作で変える値。useState(server) では、開き直しても読み直しても
 * 前の値のままになるので、次のときに届いた値に合わせる。
 * - 開き直したとき。この画面で変えたあとにほかの画面で戻していることがあるので、前に届いた値と同じでも合わせる
 * - 読み直して、前に届いた値と違う値が届いたとき。同じなら、この画面で変える前に読んだ値かもしれないので、変えた値を戻さない
 */
export function useServerValue<T>(server: T) {
  const [arrived, setArrived] = useState(server);
  const [value, setValue] = useState(server);
  const take = () => {
    setArrived(server);
    setValue(server);
  };
  if (server !== arrived && JSON.stringify(server) !== JSON.stringify(arrived)) take();
  useReopened(take);
  return [value, setValue] as const;
}
