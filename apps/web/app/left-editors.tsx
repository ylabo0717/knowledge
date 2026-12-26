'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { type LeftEditor, leftEditors, watchLeftEditors } from '../lib/left-editors';
import { useNoteWords } from '../lib/use-note-words';
import { WITHOUT_LOGIN } from '../lib/without-login';
import { cornerNotice } from './corner-alert';
import { NewNoteLink } from './new-note-link';
import { alert, textLink } from './styles';

const NONE: readonly LeftEditor[] = [];

/**
 * 保存できないまま書く画面を離れたことを、移った先のどの画面でも右下に出し、その書く画面へ戻れるようにする。
 * 離れるときの保存は結果を待たずに送るので、失敗はほかの画面に移ったあとに分かる。保存できたら消える。
 * まだ作れていないノートは、新しいノートの画面を開くと続きになる（lib/editor-session.ts の sessionToContinue）
 */
export function LeftEditors() {
  const left = useSyncExternalStore(watchLeftEditors, leftEditors, () => NONE);
  return left.length === 0 ? null : <Notice left={left} />;
}

/** 残っている入力があるとき（ブラウザーの中）だけ描く。レイアウトの事前描画で usePathname を読むと、事前描画が止まるため */
function Notice({ left }: { left: readonly LeftEditor[] }) {
  const t = useTranslations('LeftEditors');
  const { displayTitle } = useNoteWords();
  // ログインが切れて移ってきたかもしれない。いま見ているのは別の人かもしれないので、題を見せない
  if (WITHOUT_LOGIN.includes(usePathname())) return null;
  return (
    <div
      role="alert"
      className={`${cornerNotice} ${alert} grid max-h-[50vh] gap-2 overflow-y-auto`}
    >
      {left.map(({ id, title }) => (
        <p key={id} className="m-0 wrap-anywhere">
          {t.rich('unsaved', {
            title: displayTitle(title),
            a: (text) =>
              id === null ? (
                <NewNoteLink className={textLink}>{text}</NewNoteLink>
              ) : (
                <Link href={`/notes/${encodeURIComponent(id)}/edit`} className={textLink}>
                  {text}
                </Link>
              ),
          })}
        </p>
      ))}
    </div>
  );
}
