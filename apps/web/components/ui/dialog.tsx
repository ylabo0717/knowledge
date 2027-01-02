export { createDialogController } from '@ui-sdk/react/dialog';

import {
  DialogBackdrop,
  Dialog as UiDialog,
  DialogClose as UiDialogClose,
  DialogContent as UiDialogContent,
  DialogDescription as UiDialogDescription,
  DialogTitle as UiDialogTitle,
  DialogTrigger as UiDialogTrigger,
} from '@ui-sdk/react/dialog';
import { useTranslations } from 'next-intl';
import { type ComponentProps, type ReactNode, useRef } from 'react';
import { type ButtonSize, type ButtonTone, buttonClass, press } from './button';
import { OutsidePressHolds, SecondPressGuard } from './second-press-guard';

/**
 * 確かめながら進める作業のダイアログ（公開の確認など）。開くとページの操作を止めてフォーカスを中に閉じ込め、
 * Esc か外を押すと閉じて、finalFocus（なければトリガー）へフォーカスを戻す。
 * 開いた直後は、開くボタンを続けて押した 2 回目で閉じたり、中の操作を押したりしない（SecondPressGuard）。
 * 答えだけを求める確かめには AlertDialog を使う
 */
export function Dialog({
  onOpenChange,
  children,
  ...props
}: Omit<ComponentProps<typeof UiDialog>, 'pendingAnnouncement'>) {
  const t = useTranslations('Common');
  const holds = useRef(0);
  return (
    <UiDialog
      // DialogClose の action が Promise を返す間、1 秒ごとに読み上げる。部品の既定の英語ではなく、画面の言語にする
      pendingAnnouncement={t('processing')}
      onOpenChange={(open, details) => {
        if (details.reason === 'outside-press' && holds.current > 0) details.cancel();
        else onOpenChange?.(open, details);
      }}
      {...props}
    >
      <OutsidePressHolds value={holds}>{children}</OutsidePressHolds>
    </UiDialog>
  );
}

type Look = { tone?: ButtonTone; size?: ButtonSize };

export function DialogTrigger({
  tone,
  size,
  ...props
}: Omit<ComponentProps<typeof UiDialogTrigger>, 'className'> & Look) {
  return <UiDialogTrigger focusableWhenDisabled className={buttonClass(tone, size)} {...props} />;
}

/** 文字のままの操作（履歴など）と並べるトリガー。隣と同じ見た目を className で渡す */
export function DialogTextTrigger(
  props: ComponentProps<typeof UiDialogTrigger> & { className: string },
) {
  return <UiDialogTrigger {...props} />;
}

/**
 * 入力欄に見えるトリガー（ヘッダーの検索）。押すと入力欄のあるダイアログを開く。並べ方（幅など）は className で決める
 */
export function DialogFieldTrigger({
  className,
  ...props
}: Omit<ComponentProps<typeof UiDialogTrigger>, 'className'> & { className?: string }) {
  return (
    <UiDialogTrigger
      className={`inline-flex cursor-pointer items-center gap-2 rounded-full border-[1.5px] border-border bg-bg text-muted hover:border-border-strong hover:text-fg focus-visible:border-accent focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-accent/20 ${press} ${className ?? ''}`}
      {...props}
    />
  );
}

/**
 * 中身に合わせた大きさで真ん中（既定）、同じ置き方で横に広いもの（表のように、横に並ぶもの）、画面いっぱい（図の拡大のように、中身を大きく見せるもの）、
 * 中身に合わせた大きさで上寄せ（検索のように、入力で中身の高さが変わっても入力欄の位置を動かさない。画面のキーボードにも隠れにくい）
 */
const SIZES = {
  fit: 'my-auto h-fit max-h-[calc(100dvh-32px)] w-[min(40rem,calc(100vw-32px))] p-5',
  wide: 'my-auto h-fit max-h-[calc(100dvh-32px)] w-[min(64rem,calc(100vw-16px))] p-3 sm:p-5',
  screen: 'my-auto h-[calc(100dvh-16px)] w-[calc(100vw-16px)] p-3',
  top: 'mt-4 mb-auto h-fit max-h-[calc(100dvh-32px)] w-[min(40rem,calc(100vw-32px))] p-4 sm:mt-[10dvh] sm:max-h-[80dvh] [@media(max-height:26rem)]:mt-1 [@media(max-height:26rem)]:max-h-[calc(100dvh-8px)] [@media(max-height:26rem)]:gap-1 [@media(max-height:26rem)]:p-2',
};

/**
 * 画面を暗くして、真ん中に出す。高さは画面に収め、3 つの子を上から題、中身、操作の行に並べる。
 * 中身だけを縦に送るので、題と操作（確定のボタン）は、狭い画面でも長い中身でも隠れない。幅は中身で広がらない。
 * 画面いっぱいの screen だけは、中身が残りの高さに合わせて縮む。画像の編集の道具のように題と操作が高くても中身が消えないよう、高さの下限を持たせ、足りなければ全体を縦に送る
 */
export function DialogContent({
  size = 'fit',
  children,
  ...props
}: Omit<ComponentProps<typeof UiDialogContent>, 'className' | 'children'> & {
  size?: keyof typeof SIZES;
  children: ReactNode;
}) {
  return (
    <>
      <DialogBackdrop className="fixed inset-0 bg-fg/40" />
      {/*
        UI SDK の層がポップオーバーの inset を消すので、真ん中に寄せる指定を書き直す。
        押したボタンが消えるとフォーカスはダイアログ自身に移る。操作する所ではないので、ブラウザーの枠線は出さない
      */}
      <UiDialogContent
        className={`fixed inset-0 mx-auto box-border grid ${SIZES[size]} grid-cols-[minmax(0,1fr)] ${size === 'screen' ? 'grid-rows-[auto_minmax(12rem,1fr)_auto] overflow-y-auto' : 'grid-rows-[auto_minmax(0,1fr)_auto]'} gap-3 rounded-card border border-border bg-bg text-start shadow-lg text-body whitespace-normal text-fg outline-hidden`}
        {...props}
      >
        {children}
        <SecondPressGuard />
      </UiDialogContent>
    </>
  );
}

export function DialogTitle(props: Omit<ComponentProps<typeof UiDialogTitle>, 'className'>) {
  return <UiDialogTitle className="m-0 text-lead" {...props} />;
}

export function DialogDescription(
  props: Omit<ComponentProps<typeof UiDialogDescription>, 'className'>,
) {
  return <UiDialogDescription className="m-0" {...props} />;
}

export function DialogClose({
  tone,
  ...props
}: Omit<ComponentProps<typeof UiDialogClose>, 'className'> & Pick<Look, 'tone'>) {
  return <UiDialogClose className={buttonClass(tone)} {...props} />;
}
