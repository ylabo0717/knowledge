'use client';

import { notificationMails } from '@knowledge/contract';
import { safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { Select } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import { browserApi, type NotificationMails } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { savedChoice } from '../../lib/saved-choice';
import { Failure } from '../failure-message';
import { hint } from '../styles';

type Kind = keyof NotificationMails;
/** 受け取るかどうかだけを選ぶ種類。published は 3 つから選ぶ */
type SwitchKind = Exclude<Kind, 'published'>;

/** 出す順。種類を足したら、ここに並べるまで型検査が通らない（送るのに止められないメールを作らない） */
const KINDS = Object.keys({
  comment: true,
  reply: true,
  mention: true,
  shared: true,
  invited: true,
  like: true,
  link: true,
  weekly: true,
} satisfies Record<SwitchKind, true>) as SwitchKind[];

const PUBLISHED_CHOICES = notificationMails.shape.published.options;

/** 設定の、メールの種類ごとの受け取り方。選ぶとその場で保存する。通知のメールの終わりの URL（#notification-mails）からも開く */
export function MailForm({ initial }: { initial: NotificationMails }) {
  const t = useTranslations('MailSettings');
  return (
    <section aria-labelledby="notification-mails">
      <h3 id="notification-mails">{t('title')}</h3>
      <p className={`${hint} mt-0`}>{t('guide')}</p>
      <ul className="m-0 list-none divide-y divide-border p-0">
        <MailRow kind="published" initial={initial.published}>
          {({ value, change, ...names }) => (
            <Select
              items={PUBLISHED_CHOICES.map((choice) => ({
                value: choice,
                label: t(`published.${choice}`),
              }))}
              value={value}
              onValueChange={change}
              {...names}
            />
          )}
        </MailRow>
        {KINDS.map((kind) => (
          <MailRow key={kind} kind={kind} initial={initial[kind]}>
            {({ value, change, ...names }) => (
              <Switch checked={value} onCheckedChange={change} {...names} />
            )}
          </MailRow>
        ))}
      </ul>
    </section>
  );
}

/** 1 種類の行。children は受け取り方を選ぶ部品で、選んだ値（change）をその場で保存する */
function MailRow<K extends Kind>({
  kind,
  initial,
  children,
}: {
  kind: K;
  initial: NotificationMails[K];
  children: (control: {
    value: NotificationMails[K];
    change: (next: NotificationMails[K]) => void;
    'aria-labelledby': string;
    'aria-describedby': string;
  }) => ReactNode;
}) {
  const t = useTranslations('MailSettings');
  const errorMessage = useApiErrorMessage();
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [save] = useState(() =>
    savedChoice(initial, (next: NotificationMails[K]) =>
      safe(browserApi.me.update({ notificationMails: { [kind]: next } })),
    ),
  );

  async function change(next: NotificationMails[K]) {
    setValue(next);
    setSaved(false);
    setError(null);
    const result = await save(next);
    // あとから選び直していれば、その結果を待つ
    if (result === undefined) return;
    if (result.ok) {
      setSaved(true);
      return;
    }
    setValue(result.revertTo);
    setError(errorMessage(result.error, t('failed')));
  }

  // 種類を選ぶまでの型（K）のままでは、文言に入れる値があるかを確かめられない
  const row: Kind = kind;
  const id = `mail-${row}`;
  return (
    <li className="py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-baseline gap-3">
            <p id={id} className="m-0 font-bold">
              {t(`kind.${row}`)}
            </p>
            <p aria-live="polite" className={`${hint} m-0`}>
              {saved && t('saved')}
            </p>
          </div>
          <p id={`${id}-when`} className={`${hint} m-0`}>
            {t(`when.${row}`)}
          </p>
        </div>
        {/* 選ぶ部品が説明に押されて、文字の途中で折り返さないようにする */}
        <div className="shrink-0 whitespace-nowrap">
          {children({
            value,
            change,
            'aria-labelledby': id,
            'aria-describedby': `${id}-when`,
          })}
        </div>
      </div>
      {error && <Failure className="m-0 text-meta">{error}</Failure>}
    </li>
  );
}
