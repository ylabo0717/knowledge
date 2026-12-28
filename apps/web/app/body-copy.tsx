'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useEffectEvent, useState } from 'react';
import { type CopyFeedback, copyFeedback, showOnCopyButton } from '../lib/copy-feedback';
import { diagramPng } from '../lib/diagram-image';

/** 「コピーしました」（できなければ「コピーできませんでした」）を出しておく時間 */
const COPIED_MS = 2_000;

/**
 * 本文のコピーのボタン（公開するときの変換が付けたボタン）を動かす。コードの「コピー」はコードを、
 * Mermaid の図の「画像をコピー」は見えているとおりの PNG を、「ソースをコピー」は書いたままの記述を写す。
 * 結果は見えない live 領域で読み上げる（ボタンは保存した HTML の中にあるので、読み上げの印を付けない）。
 * 本文は変換済みの HTML なので、ボタンごとに付けず、ページ全体で押されたボタンを見る（読む画面とプレビューの両方に効く）
 */
export function BodyCopy() {
  const t = useTranslations('BodyCopy');
  /** 読み上げる文字と、出した回数（同じ文字が続いても中身を作り直して読み上げ直すための key） */
  const [message, setMessage] = useState({ text: '', count: 0 });
  const onClick = useEffectEvent(
    async (event: MouseEvent, feedback: CopyFeedback<HTMLButtonElement>) => {
      const button =
        event.target instanceof Element
          ? event.target.closest('.note-body :is(.code-copy, .diagram-copy)')
          : null;
      if (!(button instanceof HTMLButtonElement)) return;
      const copy = copier(button);
      if (copy === null) return;
      let copied = true;
      try {
        await copy();
      } catch {
        copied = false;
      }
      feedback.show(button, t(copied ? 'copied' : 'failed'));
    },
  );
  // 画面を外すまで 1 つを使い続ける。ページの読み直しで作り直すと、出している結果が途中で消える
  useEffect(() => {
    const feedback = copyFeedback(
      COPIED_MS,
      (text) => setMessage((previous) => ({ text, count: previous.count + 1 })),
      showOnCopyButton,
    );
    const listener = (event: MouseEvent) => void onClick(event, feedback);
    document.addEventListener('click', listener);
    return () => {
      document.removeEventListener('click', listener);
      feedback.stop();
    };
  }, []);
  return (
    <p role="status" className="sr-only">
      <span key={message.count}>{message.text}</span>
    </p>
  );
}

/** 押したボタンが写すものをクリップボードへ書く関数。写すものが見つからなければ null */
function copier(button: HTMLButtonElement): (() => Promise<void>) | null {
  if (button.matches('.code-copy')) {
    const code = button.closest('.code-block')?.querySelector('pre code');
    // Markdown の変換が末尾に足す改行だけを除き、見本に書かれた改行やタブ、空白はそのまま写す。
    return code
      ? () => navigator.clipboard.writeText((code.textContent ?? '').replace(/\n$/, ''))
      : null;
  }
  const box = button.closest<HTMLElement>('.mermaid');
  if (button.dataset.copy === 'source') {
    const source = box?.dataset.source;
    return source === undefined ? null : () => navigator.clipboard.writeText(source);
  }
  const svg = box?.querySelector<SVGSVGElement>(':scope > svg');
  // 画像は作り終える前に書き始める（Safari は押したその場で書き始めないと断る）
  return svg
    ? () => navigator.clipboard.write([new ClipboardItem({ 'image/png': diagramPng(svg) })])
    : null;
}
