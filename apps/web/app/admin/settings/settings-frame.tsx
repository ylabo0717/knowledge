'use client';

import { useTranslations } from 'next-intl';
import { createContext, type FormEvent, type ReactNode, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { labeledRow } from '../../../components/ui/field';
import { type ApiErrorMessage, useApiErrorMessage } from '../../../lib/api-error-message';
import { settingsSaver } from '../../../lib/settings-saver';
import { writtenIn } from '../../../lib/written-in';
import { Failure } from '../../failure-message';
import { RowContent } from '../../settings/row-item';

type SettingValue = { label: string; value: string };

/** 欄の中の部品に渡す、保存の様子。last は最後に保存できたときに欄に書いてあった内容で、保存のたびに別のものになる */
export const Saving = createContext<{ pending: boolean; last: { written: string } | null }>({
  pending: false,
  last: null,
});

/**
 * 管理画面の設定のフォームに共通の枠。欄（children）は設定ごとに置く。保存は全員に効くので、AI エージェントからなら人に確かめる。
 * 開いたあとにほかの画面が変えていれば、保存せずに最新の設定を見せ、書いたものは残す。もう一度「保存する」を押すと、見せた設定を上書きする
 */
export function SettingsFrame<Input, S extends Input>({
  initial,
  update,
  keyOf,
  read,
  describe,
  onConflict,
  confirm,
  notice = {},
  failureText,
  wide = false,
  children,
}: {
  /** 開いたときの設定 */
  initial: S;
  update: (input: Input & { base: Input }) => Promise<S>;
  /** 変えられる値を、比べられる 1 つの文字列にする */
  keyOf: (settings: Input) => string;
  /** 欄の値を設定にする。形が合わなければ、直し方を返す（送らない） */
  read: (data: FormData) => { settings: Input } | { error: string };
  /** 最新の設定を見せるときの、欄の名前と値 */
  describe: (settings: S) => SettingValue[];
  /** ほかの画面で変わった設定を、欄の外の案内にも反映する */
  onConflict?: (current: S) => void;
  /** AI エージェントの操作の前に、人に確かめる文 */
  confirm: string;
  /** 開いたときに出す知らせ */
  notice?: { status?: string; error?: string };
  /** 断られたわけを、欄に合わせて書き直す。省けば、API のエラーの説明を出す */
  failureText?: ApiErrorMessage;
  /** 長い文を書く欄があるので、名前を左に置かず、画面の幅いっぱいに広げるか */
  wide?: boolean;
  /** 関数なら、欄をプログラムから書き換えたときに呼ぶ関数を渡す（書き換え始めたことにする） */
  children: ReactNode | ((edited: () => void) => ReactNode);
}) {
  const t = useTranslations('SettingsFrame');
  const tCommon = useTranslations('Common');
  const errorMessage = useApiErrorMessage();
  const [status, setStatus] = useState(notice.status ?? null);
  const [error, setError] = useState(notice.error ?? null);
  const [pending, setPending] = useState(false);
  const [saveSettings] = useState(() => settingsSaver(update, keyOf, initial));
  const [latest, setLatest] = useState<S | null>(null);
  const [last, setLast] = useState<{ written: string } | null>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus(null);
    setError(null);
    const formElement = event.currentTarget;
    const sent = writtenIn(formElement);
    const written = read(new FormData(formElement));
    if ('error' in written) {
      setError(written.error);
      return;
    }
    setPending(true);
    const saved = await saveSettings(written.settings);
    setPending(false);
    if (saved.kind === 'failed') {
      setError((failureText ?? errorMessage)(saved.error, t('failed')));
      return;
    }
    if (saved.kind === 'conflicted') {
      setLatest(saved.current);
      onConflict?.(saved.current);
      setError(t('conflict'));
      return;
    }
    setLatest(null);
    setLast({ written: sent });
    // 送ったものが保存されたことを確かめてから、保存したと出す
    if (keyOf(saved.settings) !== keyOf(written.settings)) {
      setError(tCommon('changedElsewhere'));
      return;
    }
    if (writtenIn(formElement) !== sent) {
      setStatus(tCommon('editedWhileSaving'));
      return;
    }
    // 秘密の値を残すと、次にほかの欄だけを変えて保存したとき、その間にほかの管理者が変えた値を古い値に戻してしまう
    for (const secret of formElement.querySelectorAll<HTMLInputElement>('input[type=password]')) {
      secret.value = '';
    }
    setStatus(t('saved'));
  }

  /** 書き換え始めたら、前に保存したという知らせを消す */
  const edited = () => setStatus((now) => (now === t('saved') ? null : now));

  const feedback = (
    <>
      <div>
        <Button type="submit" tone="primary" disabled={pending} data-agent-confirm={confirm}>
          {t('save')}
        </Button>
      </div>
      {status && (
        <p role="status" className="m-0">
          {status}
        </p>
      )}
      {error && <Failure className="m-0">{error}</Failure>}
    </>
  );

  return (
    <form
      // 画面の JavaScript が動く前に送っても、既定の GET のように、打ったパスワードを URL に残さない
      method="post"
      className={`grid grid-cols-1 ${wide ? 'gap-3' : 'gap-5'}`}
      onSubmit={save}
      onChange={edited}
    >
      <Saving value={{ pending, last }}>
        {typeof children === 'function' ? children(edited) : children}
      </Saving>
      {wide ? (
        <div className="grid grid-cols-1 gap-3">{feedback}</div>
      ) : (
        <RowContent>{feedback}</RowContent>
      )}
      {latest && (
        <div>
          <p className="mt-0 mb-3 font-semibold">{t('latest')}</p>
          <SettingsList items={describe(latest)} />
        </div>
      )}
    </form>
  );
}

/** 設定の名前と値だけを見せる */
export function SettingsList({ items }: { items: SettingValue[] }) {
  return (
    <dl className="m-0 grid gap-3">
      {items.map(({ label, value }) => (
        <div key={label} className={labeledRow}>
          <dt className="font-bold">{label}</dt>
          <dd className="wrap-anywhere m-0 whitespace-pre-wrap">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
