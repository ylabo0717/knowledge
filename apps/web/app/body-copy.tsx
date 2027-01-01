'use client';

import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { showOnCopyButton } from '../lib/copy-feedback';
import { copiedLists } from '../lib/copy-lists';
import { diagramPng } from '../lib/diagram-image';
import { CopyOnClick } from './copy-on-click';

/**
 * 本文のコピーのボタン（公開するときの変換が付けたボタン）を動かす。コードの「コピー」はコードを、
 * Mermaid の図の「画像をコピー」は見えているとおりの PNG を、「ソースをコピー」は書いたままの記述を写す。
 * 選んで写すとき（Ctrl+C など）は、箇条書きの記号とチェックの済み・未済を文字にも残す。
 * 読む画面とプレビューの両方に効く
 */
export function BodyCopy() {
  const t = useTranslations('BodyCopy');
  useEffect(() => {
    document.addEventListener('copy', copyLists);
    return () => document.removeEventListener('copy', copyLists);
  }, []);
  return (
    <CopyOnClick
      pressed={pressedButton}
      show={showOnCopyButton}
      copied={t('copied')}
      failed={t('failed')}
    />
  );
}

/** 選んだ所に箇条書きがあれば、記号を付けた文字と、いまの見た目の HTML を写す */
function copyLists(event: ClipboardEvent) {
  // 書く画面のエディターは自分で写し終えている。Firefox では、入力欄の中で写すときも本文の選択が残っている
  const inField = event.target instanceof Element && event.target.closest('input, textarea');
  if (event.defaultPrevented || inField || event.clipboardData === null) return;
  const selection = document.getSelection();
  const copied = selection && copiedLists(selection);
  if (!copied) return;
  event.clipboardData.setData('text/plain', copied.text);
  event.clipboardData.setData('text/html', copied.html);
  event.preventDefault();
}

/** 押された本文のコピーのボタンと、その写し方 */
function pressedButton(event: MouseEvent) {
  const button =
    event.target instanceof Element
      ? event.target.closest('.note-body :is(.code-copy, .diagram-copy)')
      : null;
  if (!(button instanceof HTMLButtonElement)) return null;
  const copy = copier(button);
  return copy && { target: button, copy };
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
