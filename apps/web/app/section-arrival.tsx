'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { sectionTarget } from '../lib/toc';
import { FreshOnOpen } from './fresh-on-open';
import { arrival } from './new-note-link';

const neverChanges = () => () => {};

/**
 * 中身が出たときに、URL の節（#アンカー）へ移る。中身を遅らせて出す所（SteadyBoundary）の中に置く。移るのは、リンクで来るたびに 1 回だけ（SectionLinkLanding と同じく、来るたびに作り直す）。
 * - 画面の中のリンクで来たとき：Next.js が節へ移るのは移った先を初めて描いたときだけで、読み込み中の形を先に出すとまだ節がなく、
 *   あとで中身が出ても移らない。前の画面を送った位置が残っていることがあるので、送った位置によらず移る
 * - ページを新しく読み込んだとき：ブラウザーはページを読み終えるまで（遅れた欄が届くまで）移らず、それまでページの頭を
 *   読ませてから飛ばすことになるので、読み込みの途中に出たら移る。読み終えていればブラウザーが移っている。読む人がもう送っていれば移らない
 *
 * 戻る・進むでは、戻した位置のままにする。残した画面では部品の状態で、作り直した画面では来た操作（arrival）で見分ける。
 * 来た操作が分からない（Navigation API がない）ブラウザーでは、リンクで来たときに節へ着くほうを選び、作り直した画面に戻ったときも移る。
 * history.state に印を残す方法は、画面の読み直し（router.refresh）で Next.js が消すので使わない
 */
export function SectionArrival() {
  return (
    <FreshOnOpen>
      <Arrival />
    </FreshOnOpen>
  );
}

function Arrival() {
  // ページと一緒に読み込んだ（ハイドレーションで描いた）か、画面の中を移ったあとに描いたか
  const loaded = useSyncExternalStore(
    neverChanges,
    () => false,
    () => true,
  );
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    const settled = loaded
      ? document.readyState !== 'loading' || window.scrollY !== 0
      : arrival.current() === 'traverse';
    if (settled) return;
    const target = sectionTarget(location.hash, (id) => document.getElementById(id) !== null);
    if (target !== null) document.getElementById(target)?.scrollIntoView();
  }, [loaded]);
  return null;
}
