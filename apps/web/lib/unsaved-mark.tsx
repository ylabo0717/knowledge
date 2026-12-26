'use client';

import { useEffect } from 'react';

let leaving = false;

/**
 * アプリが自分でページごと読み込み直す（ログアウト・ログイン・言語の変更）直前に呼び、本の編集などに残った変更のために確かめさせない。
 * もう済ませたログアウトなどを、ここで止めると、前の人の画面が残ったり、ボタンが待ったままになったりするため
 */
export function leaveUnasked(): void {
  leaving = true;
}

const confirmUnload = (event: BeforeUnloadEvent) => {
  if (!leaving && document.querySelector('[data-unsaved]') !== null) event.preventDefault();
  leaving = false;
};

// 同じ関数は何度足しても 1 つなので、数えない。隠れたあとで印が消えたときには外す機会がなく、印がなければ何もしないので、外さない
const watch = () => window.addEventListener('beforeunload', confirmUnload);

/**
 * 保存していない変更がある間だけ置く、見えない印。タブを閉じる・読み込み直すときに、ブラウザーに確かめさせる。
 * ほかのページへ移ったあとも確かめさせる。移っても画面は隠れて残り（Activity）、「戻る」で続きを書けるため。
 * 隠れると effect は片付けられるが、DOM は残り、保存し終えたか画面が捨てられたときにだけ消える。だから、変更の有無は DOM で見る
 */
export function UnsavedMark() {
  useEffect(watch, []);
  return <span hidden data-unsaved />;
}
