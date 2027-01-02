'use client';
import { useTranslations } from 'next-intl';
import { ArrowDownIcon } from '../../components/ui/icons';
import type { EditorBody } from '../../lib/editor-body';
import { sideButton } from './markdown-editor';

/** 長い本文のどこからでも、1 回で末尾に移って書き足せるようにする */
export function EndButton({ body }: { body: EditorBody }) {
  const label = useTranslations('Editor')('toEnd');
  function writeAtEnd() {
    const { view } = body;
    view?.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
    view?.focus();
  }
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={sideButton}
      onClick={writeAtEnd}
    >
      <ArrowDownIcon className="size-5" />
    </button>
  );
}
