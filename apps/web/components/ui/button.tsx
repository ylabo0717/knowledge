import { Button as UiButton } from '@ui-sdk/react/button';
import { useTranslations } from 'next-intl';
import type { ComponentProps } from 'react';

/** primary は画面の主な操作（公開する、ログインなど）、danger は取り消せない操作（削除・失効）、ghost はたくさん並べる選択肢と、隣の操作より弱く見せるもの */
export type ButtonTone = 'default' | 'primary' | 'danger' | 'ghost';
/**
 * small はコメントの「返信」「編集」「削除」。
 * icon はアイコンだけの丸いボタン（一覧のカードのブックマーク）、icon-large はその大きいもの（ノートを読む画面で本文の横に並ぶ操作）。名前は読み上げだけの文字（sr-only）で付ける
 */
export type ButtonSize = 'default' | 'small' | 'icon' | 'icon-large';

const tones: Record<ButtonTone, string> = {
  default: 'border-border bg-bg text-fg hover:border-border-strong',
  primary:
    'border-primary bg-primary text-on-primary hover:border-primary-hover hover:bg-primary-hover',
  danger: 'border-danger/30 bg-bg text-danger hover:bg-danger-bg',
  /** 枠も地もなく、ポインターを重ねたときだけ淡い地を敷く。たくさん並べる選択肢（絵文字を選ぶ面）と、隣の操作より弱く見せるもの（ゴミ箱の「完全に削除」）に使う */
  ghost: 'border-transparent bg-transparent text-fg hover:bg-canvas',
};
const sizes: Record<ButtonSize, string> = {
  default: 'min-h-10 px-5 py-2 has-[>svg:first-child]:pl-3.5',
  small: 'min-h-8 px-3.5 py-1.5 text-meta has-[>svg:first-child]:pl-2.5',
  icon: 'size-9 shrink-0 p-0',
  'icon-large': 'size-11 shrink-0 p-0 text-lead',
};

/** 押すと少し縮み、離すとばねで戻る。動きを減らす設定の人には動かさない */
export const press =
  'transition-transform duration-300 ease-spring active:scale-96 data-disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100';

/**
 * ボタンの見た目。UI SDK のほかの部品（ダイアログのボタンなど）も同じ見た目にする。
 * 丸ごと丸めた形・太めの枠・太字にして、押せるものだと一目で分かるようにする。主なボタンは塗りの色だけで目立たせる。
 * リンク（linkButton）でもボタンでも同じ高さになるよう、余白と枠を高さに含める（リンクは、何もしないと含めない）。
 * 高さは下限だけを決め、文字を大きくしたときや長い名前が折り返したときは伸ばす。1 語が枠より長ければ、語の途中でも折る。
 * アイコンで始まるボタンは左の余白を詰める（左右を同じにすると、アイコンが丸い端の中心より内側に入り、中身が右に寄って見える）
 */
export function buttonClass(tone: ButtonTone = 'default', size: ButtonSize = 'default'): string {
  return `box-border inline-flex max-w-full cursor-pointer select-none items-center justify-center gap-1.5 rounded-full border-[1.5px] text-center font-bold leading-tight wrap-break-word data-disabled:cursor-default data-disabled:opacity-60 ${press} ${tones[tone]} ${sizes[size]}`;
}

/**
 * ボタン。送っている間など disabled で押せないときも、フォーカスを残す（aria-disabled にし、押しても何もしない）。
 * 押したボタンを disabled 属性で止めると、フォーカスが body に落ち、キーボードの位置が失われるため。
 * ダイアログなどを開くボタン（DialogTrigger・AlertDialogTrigger・PopoverTrigger）も同じにする
 */
export function Button({
  tone,
  size,
  className,
  ...props
}: Omit<ComponentProps<typeof UiButton>, 'className' | 'pendingAnnouncement'> & {
  tone?: ButtonTone;
  size?: ButtonSize;
  className?: string;
}) {
  const t = useTranslations('Common');
  return (
    <UiButton
      // onClick が Promise を返すと、待っている間 1 秒ごとに読み上げる。部品の既定の英語ではなく、画面の言語にする
      pendingAnnouncement={t('processing')}
      focusableWhenDisabled
      className={`${buttonClass(tone, size)} ${className ?? ''}`}
      {...props}
    />
  );
}
