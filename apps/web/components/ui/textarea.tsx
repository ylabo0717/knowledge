import { toStorableText } from '@knowledge/contract';
import { Textarea as UiTextarea } from '@ui-sdk/react/textarea';
import { type ComponentProps, useEffect, useEffectEvent, useId, useState } from 'react';
import { fieldFocus, fieldFrame } from './surface';

/**
 * サーバーの HTML が出てから画面が動き出すまでに、欄へ打った文字。初めから文（text）が入っている複数行の欄は、
 * 動き出すときに React がその文へ書き戻すので、書き戻す前の最初の描画で欄から読む。打っていなければ undefined。
 * 1 行の欄（input）は書き戻されず、UI SDK が打った文字を受け取る。
 * ブラウザーが前に開いたときの文を欄へ戻すと、打った文字と区別できないので、autoComplete は切る
 */
function useTypedBeforeStart(text: string | undefined) {
  const id = useId();
  const shown = () =>
    document.querySelector<HTMLTextAreaElement>(`textarea[data-early="${id}"]`)?.value;
  const [typed] = useState(() => {
    if (text === undefined || typeof document === 'undefined') return undefined;
    const current = shown();
    return current === text ? undefined : current;
  });
  return { typed, shown, early: { 'data-early': id, autoComplete: 'off' } };
}

export function Textarea({
  defaultValue,
  ...props
}: Omit<ComponentProps<typeof UiTextarea>, 'className'>) {
  const { typed, early } = useTypedBeforeStart(defaultValue);
  return (
    <UiTextarea
      className={`${fieldFrame} ${fieldFocus} w-full resize-y px-3 py-2`}
      {...early}
      defaultValue={typed ?? defaultValue}
      {...props}
    />
  );
}

/** 1 行だけの文にする。改行は前後の空白ごと 1 つの空白にし、保存できない文字は取り除く */
const oneLine = (text: string) => toStorableText(text).replace(/\s*[\r\n]+\s*/g, ' ');

/** 入れた文を 1 行にして渡す onValueChange */
const keepOneLine =
  (
    onValueChange: (text: string) => void,
  ): NonNullable<ComponentProps<typeof UiTextarea>['onValueChange']> =>
  (value, { event }) => {
    const text = oneLine(value);
    const field = event?.target;
    if (text !== value && field instanceof HTMLTextAreaElement) {
      // 描き直しに任せるとカーソルが末尾へ飛ぶので、先に欄を書き換えて元の位置へ戻す
      const caret = oneLine(value.slice(0, field.selectionStart)).length;
      field.value = text;
      field.setSelectionRange(caret, caret);
    }
    onValueChange(text);
  };

/** 長い文は折り返して全部見せるが、改行は入れさせない欄。貼り付けた改行は空白にし、Enter では何もしない */
export function OneLineTextarea({
  onValueChange,
  ...props
}: Omit<ComponentProps<typeof Textarea>, 'onValueChange' | 'onSubmit' | 'submitShortcut'> & {
  onValueChange: (text: string) => void;
}) {
  return (
    <Textarea
      submitShortcut="enter"
      onSubmit={() => {}}
      onValueChange={keepOneLine(onValueChange)}
      {...props}
    />
  );
}

/**
 * 書く画面の題。枠を付けず大きな太字にし、入力しているときだけ下線でどこにいるかを示す。
 * 長い題は折り返して全部見せる。題は 1 行なので、改行は入れさせない。保存できない文字も入れさせない（入ると、消すまで自動保存がすべて断られる）。Enter では onEnter を呼ぶ（日本語の変換の確定では呼ばない）
 */
export function TitleInput({
  value,
  onValueChange,
  onEnter,
  ...props
}: Omit<
  ComponentProps<typeof UiTextarea>,
  'className' | 'value' | 'onValueChange' | 'onSubmit' | 'submitShortcut' | 'autoResize' | 'rows'
> & {
  value: string;
  onValueChange: (title: string) => void;
  onEnter: () => void;
}) {
  const { typed, shown, early } = useTypedBeforeStart(value);
  // 動き出す前に打った題は、最初の描画では欄にだけ出し、動き出したら画面の状態に渡す。描画の間に続きを打っていることもあるので、欄から読み直す
  const [started, setStarted] = useState(typed === undefined);
  const start = useEffectEvent(() => {
    if (typed === undefined) return;
    onValueChange(oneLine(shown() ?? typed));
    setStarted(true);
  });
  useEffect(() => start(), []);
  return (
    <UiTextarea
      {...early}
      value={started ? value : typed}
      // 幅を決めないと、入力欄の既定の幅のまま縮まず、狭い所ではみ出す
      className="min-w-0 grow resize-none border-0 border-b-2 border-b-transparent px-0 py-1 text-title font-bold focus:border-b-accent focus:outline-hidden"
      rows={1}
      autoResize
      submitShortcut="enter"
      onSubmit={onEnter}
      onValueChange={keepOneLine(onValueChange)}
      {...props}
    />
  );
}
