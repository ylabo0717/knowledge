import {
  Command as UiCommand,
  CommandEmpty as UiCommandEmpty,
  CommandGroup as UiCommandGroup,
  CommandGroupLabel as UiCommandGroupLabel,
  CommandInput as UiCommandInput,
  CommandItem as UiCommandItem,
  CommandList as UiCommandList,
  CommandStatus as UiCommandStatus,
} from '@ui-sdk/react/command';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ComponentProps, MouseEvent, ReactNode } from 'react';

/**
 * 入力欄の下に候補を並べ、上下の矢印で選んで Enter で開く一覧（ヘッダーの検索）。入力欄にフォーカスを置いたまま選ぶ。
 * Esc は入力を消し、空ならダイアログに任せて閉じる。日本語の変換中のキー（変換を確かめる Enter など）は UI SDK が受け流すので、候補を開かない
 */
export function Command({
  className,
  ...props
}: Omit<ComponentProps<typeof UiCommand>, 'className' | 'pendingAnnouncement'> & {
  /** 並べ方（行の割り振りなど） */
  className?: string;
}) {
  const t = useTranslations('Common');
  return <UiCommand pendingAnnouncement={t('processing')} className={className} {...props} />;
}

export function CommandInput(props: Omit<ComponentProps<typeof UiCommandInput>, 'className'>) {
  return (
    <UiCommandInput
      className="box-border w-full min-w-0 rounded-control border-[1.5px] border-border bg-bg px-3 py-2 hover:border-border-strong focus:border-accent focus:outline-hidden focus:ring-3 focus:ring-accent/20"
      // 見えない候補へ移動しないよう、行が収まらない間は Enter で表示位置だけを直す。
      // スクロール量と行の座標の丸め方が違うので、端の 1px は許す。
      onKeyDownCapture={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        const input = event.currentTarget;
        const active = document.getElementById(input.getAttribute('aria-activedescendant') ?? '');
        const list = document.getElementById(input.getAttribute('aria-controls') ?? '');
        if (!active || !list) return;
        const row = active.getBoundingClientRect();
        const box = list.getBoundingClientRect();
        if (
          row.height > 0 &&
          row.top >= Math.max(0, box.top) - 1 &&
          row.bottom <= Math.min(window.innerHeight, box.bottom) + 1
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        active.scrollIntoView({ block: 'nearest' });
      }}
      {...props}
    />
  );
}

/** 候補の一覧。長ければこの中だけを縦に送る（矢印で選んだ候補は見える所まで送られる） */
export function CommandList(props: Omit<ComponentProps<typeof UiCommandList>, 'className'>) {
  return (
    <UiCommandList className="row-start-3 min-h-0 overflow-y-auto overscroll-contain" {...props} />
  );
}

/** 名前を付けた候補のまとまり（記事・本・タグ・人など） */
export function CommandGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <UiCommandGroup className="py-1">
      <UiCommandGroupLabel className="px-2 py-1 text-meta font-semibold text-muted">
        {label}
      </UiCommandGroupLabel>
      {children}
    </UiCommandGroup>
  );
}

/** ほかのページへ移る候補。押しても Enter でも、リンクと同じく移る（修飾キー付きで押せば新しいタブなど、ブラウザーに任せる） */
export function CommandLinkItem({
  value,
  href,
  onClick,
  children,
  ...data
}: {
  value: string;
  href: string;
  /** リンクに付ける印（data-*） */
  [data: `data-${string}`]: string | number;
  /** 移る前にすることがあるとき（preventDefault すれば、移るのは呼び出し側に任せる）。Enter で選んだときも呼ぶ */
  onClick?: (event: MouseEvent<HTMLAnchorElement>, href: string) => void;
  children: ReactNode;
}) {
  return (
    <UiCommandItem
      value={value}
      render={<Link {...data} href={href} onClick={onClick && ((event) => onClick(event, href))} />}
      className="flex cursor-pointer items-center gap-2 rounded-control px-3 py-2 text-fg no-underline outline-none hover:no-underline data-highlighted:bg-subtle-bg forced-colors:data-highlighted:contrast-outline"
    >
      {children}
    </UiCommandItem>
  );
}

/** 何も並ばないときの案内。出たときに読み上げる */
export function CommandEmpty(props: Omit<ComponentProps<typeof UiCommandEmpty>, 'className'>) {
  return <UiCommandEmpty className="px-2 py-1 text-meta text-muted" {...props} />;
}

/** 候補の数や、読み込めなかったことを知らせる。変わると読み上げる */
export function CommandStatus(props: Omit<ComponentProps<typeof UiCommandStatus>, 'className'>) {
  return (
    <UiCommandStatus
      className="px-2 text-meta text-muted empty:hidden [@media(max-height:26rem)]:sr-only"
      {...props}
    />
  );
}
