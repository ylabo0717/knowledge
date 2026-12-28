'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { type CopyFeedback, copyFeedback, type ShowResult } from '../lib/copy-feedback';

/** コピーの結果を出しておく時間 */
const COPIED_MS = 2_000;

/** 押されたコピーのボタンやリンクと、クリップボードへ書く関数 */
interface PressedCopy<T> {
  target: T;
  copy: () => Promise<void>;
}

/**
 * 変換済みの本文の HTML の中にある、コピーのボタンやリンクを動かす。ボタンごとに付けられないので、ページ全体のクリックを見る。
 * pressed は、押されたものがコピーのボタンやリンクなら写し方を、違えば null を返す。
 * 結果は、押したものに show で少しの間出し、見えない live 領域で読み上げる（押したものは保存した HTML の中にあるので、読み上げの印を付けない）
 */
export function CopyOnClick<T extends HTMLElement>({
  pressed,
  show,
  copied,
  failed,
}: {
  pressed: (event: MouseEvent) => PressedCopy<T> | null;
  /** 部品の外で決めた関数を渡す（描くたびに作り直すと、出している結果が途中で消える） */
  show: ShowResult<T>;
  /** 写せたときと、写せなかったときの文言 */
  copied: string;
  failed: string;
}) {
  /** 読み上げる文字と、出した回数（同じ文字が続いても中身を作り直して読み上げ直すための key） */
  const [message, setMessage] = useState({ text: '', count: 0 });
  const onClick = useEffectEvent(async (event: MouseEvent, feedback: CopyFeedback<T>) => {
    const found = pressed(event);
    if (found === null) return;
    let result = copied;
    try {
      await found.copy();
    } catch {
      result = failed;
    }
    feedback.show(found.target, result);
  });
  // 画面を外すまで 1 つを使い続ける。公開し直しや読み直しで作り直すと、出している結果が途中で消える
  useEffect(() => {
    const feedback = copyFeedback(
      COPIED_MS,
      (text) => setMessage((previous) => ({ text, count: previous.count + 1 })),
      show,
    );
    const listener = (event: MouseEvent) => void onClick(event, feedback);
    document.addEventListener('click', listener);
    return () => {
      document.removeEventListener('click', listener);
      feedback.stop();
    };
  }, [show]);
  return (
    <p role="status" className="sr-only">
      <span key={message.count}>{message.text}</span>
    </p>
  );
}
