'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type Messages, useTranslations } from 'next-intl';
import { type ComponentProps, type MouseEvent, type ReactNode, useState } from 'react';
import { startMove } from '../lib/pending-move';
import { settleOpenEditors } from '../lib/pending-saves';
import { opensInThisTab } from '../lib/same-tab-click';
import { CornerAlert } from './corner-alert';

/** 保存を待ってから移るときの、断るわけと、移る直前にすること */
interface SettledMove {
  /** 保存できず、移らなかったときに出すわけ（SettledMove の文言の名前） */
  refusal: keyof Messages['SettledMove'];
  /** 移る直前に、行き先を渡して呼ぶ */
  onLeave?: (to: string) => void;
  /** 保存が済んでから、押した時刻を渡して行き先を調べる。省くと href へ移る。調べられなければ、href をページごと読み込み直して開く */
  destination?: (clickedAt: Date) => Promise<string>;
}

/**
 * 開いている書く画面の保存を待ってから移る。onClick は href へのリンクに付け、alert は移らなかったわけなので、押したリンクが消えても残る所に置く。
 * 保存できなければ移らずにわけを出す（入力を消さない）。先に移ると、すぐ同じノートを開き直したときに保存前の下書きが出るため。
 * 待つ間にほかのページへ移っていれば、移らず、わけも出さない（lib/pending-move.ts）
 */
export function useSettledMove({ refusal, onLeave, destination }: SettledMove): {
  onClick: (event: MouseEvent<HTMLAnchorElement>, href: string) => void;
  alert: ReactNode;
} {
  const t = useTranslations('SettledMove');
  const router = useRouter();
  const [refused, setRefused] = useState(false);
  return {
    onClick: (event, href) => {
      if (!opensInThisTab(event)) return;
      event.preventDefault();
      setRefused(false);
      const clickedAt = new Date();
      const move = startMove();
      void settleOpenEditors().then(async (saved) => {
        if (!move.stands()) return;
        if (!saved) {
          setRefused(true);
          return;
        }
        const to = destination ? await destination(clickedAt).catch(() => null) : href;
        if (!move.stands()) return;
        if (to === null) {
          window.location.assign(href);
          return;
        }
        onLeave?.(to);
        router.push(to);
      });
    },
    alert: refused && <CornerAlert onDismiss={() => setRefused(false)}>{t(refusal)}</CornerAlert>,
  };
}

/** 開いている書く画面の保存を待ってから移るリンク（ヘッダーの「書く」、自分のノートの一覧の行） */
export function SettledLink({
  href,
  refusal,
  onLeave,
  destination,
  children,
  ...props
}: Omit<ComponentProps<typeof Link>, 'href' | 'onClick'> & { href: string } & SettledMove) {
  const { onClick, alert } = useSettledMove({ refusal, onLeave, destination });
  return (
    <>
      <Link {...props} href={href} onClick={(event) => onClick(event, href)}>
        {children}
      </Link>
      {alert}
    </>
  );
}
