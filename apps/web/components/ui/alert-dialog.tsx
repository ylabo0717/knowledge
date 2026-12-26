import {
  AlertDialogBackdrop,
  AlertDialog as UiAlertDialog,
  AlertDialogClose as UiAlertDialogClose,
  AlertDialogContent as UiAlertDialogContent,
  AlertDialogDescription as UiAlertDialogDescription,
  AlertDialogTitle as UiAlertDialogTitle,
  AlertDialogTrigger as UiAlertDialogTrigger,
} from '@ui-sdk/react/alert-dialog';
import { useTranslations } from 'next-intl';
import type { ComponentProps, ReactNode } from 'react';
import { type ButtonSize, type ButtonTone, buttonClass } from './button';
import { SecondPressGuard } from './second-press-guard';

/**
 * 取り消せない操作の前に確かめるダイアログ。開くと最初の AlertDialogClose（「やめる」を先に置く）にフォーカスが移り、
 * Esc で閉じるとトリガーに戻る。確かめたあとの操作は、value="confirm" の AlertDialogClose の action に渡す
 */
export function AlertDialog(
  props: Omit<ComponentProps<typeof UiAlertDialog>, 'pendingAnnouncement'>,
) {
  const t = useTranslations('Common');
  // action が Promise を返す間、1 秒ごとに読み上げる。部品の既定の英語ではなく、画面の言語にする
  return <UiAlertDialog pendingAnnouncement={t('processing')} {...props} />;
}

type Look = { tone?: ButtonTone; size?: ButtonSize };

export function AlertDialogTrigger({
  tone,
  size,
  ...props
}: Omit<ComponentProps<typeof UiAlertDialogTrigger>, 'className'> & Look) {
  return (
    <UiAlertDialogTrigger focusableWhenDisabled className={buttonClass(tone, size)} {...props} />
  );
}

/** 画面を暗くして、真ん中に出す。高さは画面に収め、収まらない分は中を縦に送る（低い画面や大きな文字でも、確定のボタンまで届く） */
export function AlertDialogContent({
  children,
  ...props
}: Omit<ComponentProps<typeof UiAlertDialogContent>, 'className' | 'children'> & {
  children: ReactNode;
}) {
  return (
    <>
      <AlertDialogBackdrop className="fixed inset-0 bg-fg/40" />
      {/*
        UI SDK の層がポップオーバーの inset を消すので、真ん中に寄せる指定を書き直す。
        中身はトリガーのそば（表のセルの中など）に描かれ、文字の大きさや折り返しを引き継ぐので、ページの既定に戻す
      */}
      <UiAlertDialogContent
        className="fixed inset-0 m-auto box-border grid h-fit max-h-[calc(100dvh-32px)] w-[min(28rem,calc(100vw-32px))] grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto overscroll-contain rounded-card border border-border bg-bg p-5 text-start shadow-lg text-body whitespace-normal text-fg"
        {...props}
      >
        {children}
        {/* 開くボタンを続けて押した 2 回目で、確かめずに実行しないようにする */}
        <SecondPressGuard />
      </UiAlertDialogContent>
    </>
  );
}

export function AlertDialogTitle(
  props: Omit<ComponentProps<typeof UiAlertDialogTitle>, 'className'>,
) {
  return <UiAlertDialogTitle className="m-0 text-lead" {...props} />;
}

export function AlertDialogDescription(
  props: Omit<ComponentProps<typeof UiAlertDialogDescription>, 'className'>,
) {
  return <UiAlertDialogDescription className="m-0" {...props} />;
}

export function AlertDialogClose({
  tone,
  ...props
}: Omit<ComponentProps<typeof UiAlertDialogClose>, 'className'> & Pick<Look, 'tone'>) {
  return <UiAlertDialogClose className={buttonClass(tone)} {...props} />;
}
