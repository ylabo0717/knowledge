import { createContext, type RefObject, useContext, useEffect, useState } from 'react';

/** 続けて押した 2 回目が届きうる間（ミリ秒）。OS の既定のダブルクリックの間隔 */
const SECOND_PRESS_MS = 500;

/** 外を押しても閉じない理由の数。いるあいだの SecondPressGuard が 1 つずつ数え、ダイアログが読む */
export const OutsidePressHolds = createContext<RefObject<number>>({ current: 0 });

/**
 * 出た直後のダイアログ（か、替わった直後の中身）で、続けて押した 2 回目を受け止める。前の画面へ向けた押下が、
 * 同じ位置に出た別の操作や、小さくなったダイアログの外に当たらないようにする。
 * ダイアログの直下の最後に置く。全体に覆いを重ね（キーボードの操作は待たせない）、外を押しても閉じない。
 * inert や pointer-events で受け付けなくすると、下のダイアログに当たって外を押した扱いになるので、覆いで受ける
 */
export function SecondPressGuard() {
  const holds = useContext(OutsidePressHolds);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (done) return;
    holds.current += 1;
    const timer = setTimeout(() => setDone(true), SECOND_PRESS_MS);
    return () => {
      holds.current -= 1;
      clearTimeout(timer);
    };
  }, [holds, done]);
  return done ? null : <span data-slot="second-press-guard" className="absolute inset-0" />;
}
