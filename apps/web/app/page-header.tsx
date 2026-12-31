import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowLeftIcon } from '../components/ui/icons';
import { actionLink } from './styles';

type BackTarget = { href: string; label: string };

/** 上の画面へ戻るリンク */
export function BackLink({ href, label }: BackTarget) {
  return (
    <Link href={href} className={`${actionLink} min-w-0`}>
      <ArrowLeftIcon />
      <span className="min-w-0 wrap-anywhere">{label}</span>
    </Link>
  );
}

/**
 * 画面の頭。戻るリンク・見出し・右に寄せる操作・案内を、どの画面でも同じ位置と間隔で出す。
 * 見出し（h1）を画面ごとに書くと位置と大きさがずれるので、ここからだけ出す（biome-plugins/page-header.grit が確かめる）。
 * 絵文字やアイコンと組む見出し（ノート・本・人）、画面いっぱいに出す HTML のビューアーの見出し（ボタンと 1 行に並べる）、読み上げにだけ出す見出し（sr-only）は別
 */
export function PageHeader({
  mark,
  title,
  back,
  backExtra,
  actions,
  guide,
  focusId,
}: {
  /** 見出しの上の印。付けると、印と見出しを真ん中にそろえる（入口の画面） */
  mark?: ReactNode;
  title: ReactNode;
  back?: BackTarget;
  /** 戻るリンクの右に並べるもの（一覧の絞り込みを外すリンク） */
  backExtra?: ReactNode;
  /** 見出しの右に置く操作 */
  actions?: ReactNode;
  /** 画面の案内。毎回は読まない説明を置かず、1 文か 2 文にする */
  guide?: ReactNode;
  /** 操作のあとで見出しへフォーカスを移す画面の、見出しの ID */
  focusId?: string;
}) {
  return (
    <header className={mark === undefined ? 'mb-6' : 'mb-6 text-center'}>
      {back && (
        <div className="mb-3 flex flex-wrap items-center gap-x-4 text-meta">
          <BackLink {...back} />
          {backExtra}
        </div>
      )}
      {mark}
      <div
        className={`flex flex-wrap items-center gap-x-4 gap-y-2 ${mark === undefined ? 'justify-between' : 'mt-3 justify-center'}`}
      >
        <h1
          className="m-0 min-w-0 wrap-anywhere"
          {...(focusId !== undefined && { id: focusId, tabIndex: -1 })}
        >
          {title}
        </h1>
        {actions}
      </div>
      {guide && <p className="mt-2 mb-0 text-muted">{guide}</p>}
    </header>
  );
}
