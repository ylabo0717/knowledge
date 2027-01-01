'use client';

import {
  EMAIL_MAX_LENGTH,
  LOGIN_CODE_LENGTH,
  LOGIN_CODE_LIFETIME_MINUTES,
} from '@knowledge/contract';
import { isDefinedError, ORPCError, safe } from '@orpc/client';
import { useLocale, useTranslations } from 'next-intl';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { CodeInput } from '../../components/ui/code-input';
import { Field, FieldLabel } from '../../components/ui/field';
import { LogInIcon, SendIcon } from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { browserApi } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { enterApp } from '../../lib/enter-app';
import { safeNextPath } from '../../lib/next-path';
import { ClientForm } from '../client-form';
import { form, textLink, touchTarget } from '../styles';

/** 文中の小さな操作。preflight がないので、ボタンの既定の枠と背景を消す。押せない間もフォーカスを残すよう、aria-disabled で止める */
const textButton = `${touchTarget} cursor-pointer border-0 bg-transparent p-0 text-accent hover:underline aria-disabled:cursor-default aria-disabled:text-muted aria-disabled:no-underline`;
/** コードを送り直せるようになるまでの秒数。続けて押してメールを重ねて送らないようにする */
const RESEND_COOLDOWN_SECONDS = 30;

function isLoginLimit(error: unknown): error is ORPCError<'TOO_MANY_LOGIN_ATTEMPTS', unknown> {
  return error instanceof ORPCError && error.defined && error.code === 'TOO_MANY_LOGIN_ATTEMPTS';
}

/** 使えないアドレスを断られたときの、管理者が決めた案内。決めていないか、ほかの失敗なら空 */
function refusalGuide(error: unknown): string {
  const refused = (e: unknown): e is ORPCError<'EMAIL_DOMAIN_NOT_ALLOWED', { guide: string }> =>
    e instanceof ORPCError && e.defined && e.code === 'EMAIL_DOMAIN_NOT_ALLOWED';
  return refused(error) ? error.data.guide : '';
}

function LoginAlert({ message, guide }: { message: string; guide: string }) {
  return (
    <div role="alert" className="flex flex-col gap-2">
      <p className="m-0 text-danger">{message}</p>
      {guide && <p className="wrap-anywhere m-0 whitespace-pre-line">{guide}</p>}
    </div>
  );
}

function useLoginError() {
  const t = useTranslations('LoginForm');
  const locale = useLocale();
  const message = useApiErrorMessage();
  return (error: unknown, limit: 'requestLimit' | 'checkLimit') => {
    if (isLoginLimit(error) && error.data instanceof Date) {
      return t(limit, {
        time: error.data.toLocaleString(locale, {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          second: '2-digit',
        }),
      });
    }
    return message(error, t('failed'));
  };
}

/**
 * メールアドレスにコードを送り、届いたコードでログインする 2 段階のフォーム。
 * コードはこのブラウザーの Cookie と結びつくので、メールを開いた端末ではなくこの画面に入力する。
 * sso は SSO でログインするボタンのまとまり。アドレスを入れる段だけ上に置き、主なボタンを譲って、入力欄に最初の焦点を当てない。
 * コードを送ったあとは、入力する欄だけを出す（主なボタンを 2 つ並べない）。
 * 本人の言語が未設定なら、API がログイン時に画面の言語を保存する
 */
export function LoginForm({ sso }: { sso?: ReactNode }) {
  const t = useTranslations('LoginForm');
  const locale = useLocale();
  const errorMessage = useLoginError();
  /** コードを送ったアドレス。null ならまだ送っていない */
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; guide: string } | null>(null);
  const [pending, setPending] = useState(false);

  async function requestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email')).trim();
    setPending(true);
    setError(null);
    const result = await safe(browserApi.auth.requestCode({ email, locale }));
    setPending(false);
    if (result.error === null) setSentTo(email);
    else {
      const { error } = result;
      setError({ message: errorMessage(error, 'requestLimit'), guide: refusalGuide(error) });
    }
  }

  if (sentTo !== null) {
    return (
      <CodeStep
        description={t.rich('codeSent', {
          strong: (text) => <strong className="font-semibold">{text}</strong>,
          email: sentTo,
          digits: LOGIN_CODE_LENGTH,
          minutes: LOGIN_CODE_LIFETIME_MINUTES,
        })}
        again={{
          resend: () => browserApi.auth.requestCode({ email: sentTo, locale }),
          onChangeEmail: () => {
            setSentTo(null);
            setError(null);
          },
        }}
      />
    );
  }

  const byEmail = (
    <ClientForm className={form} onSubmit={requestCode}>
      <p className="m-0">{t('description')}</p>
      <Field>
        <FieldLabel>{t('email')}</FieldLabel>
        <Input
          name="email"
          type="email"
          autoComplete="email"
          required
          maxLength={EMAIL_MAX_LENGTH}
          autoFocus={sso === undefined}
        />
      </Field>
      {error && <LoginAlert {...error} />}
      <Button type="submit" tone={sso === undefined ? 'primary' : 'default'} disabled={pending}>
        <SendIcon />
        {t('sendCode')}
      </Button>
    </ClientForm>
  );
  if (sso === undefined) return byEmail;
  return (
    <div className="flex flex-col gap-6">
      {sso}
      <section className="flex flex-col gap-3 border-border border-t pt-6">{byEmail}</section>
    </div>
  );
}

/**
 * 同じアドレスのアカウントに SSO のアカウントをつなぐ前に、届いたコードを入れるフォーム。
 * コードは SSO でログインし直すと送り直されるので、startHref（SSO を始めるリンク先）を出す
 */
export function SsoLinkForm({ startHref }: { startHref: string }) {
  const t = useTranslations('LoginForm');
  return (
    <CodeStep
      description={t('ssoLinkCodeSent', {
        digits: LOGIN_CODE_LENGTH,
        minutes: LOGIN_CODE_LIFETIME_MINUTES,
      })}
      again={{ startHref }}
    />
  );
}

/**
 * 届いたコードを入れる段。すべての桁がそろったらすぐに送る（ボタンは押さなくてよい）。
 * 違えばマスを揺らして空にし、打ち直せるようにする。届かないなど、コードを確かめられなかったときは、
 * 打ったコードを残し、同じコードでもう一度送れるようにする
 */
function CodeStep({
  description,
  again,
}: {
  description: ReactNode;
  /** コードが届かないときにすること。この画面から送り直すか、SSO でログインし直す */
  again: { resend: () => Promise<unknown>; onChangeEmail: () => void } | { startHref: string };
}) {
  const t = useTranslations('LoginForm');
  const errorMessage = useLoginError();
  const locale = useLocale();
  const [code, setCode] = useState('');
  /** rejected はコードが違ったときだけ true。マスを赤くするのはこのときだけ（通信やコードの送り直しの失敗では赤くしない） */
  const [error, setError] = useState<{
    message: string;
    guide: string;
    rejected: boolean;
  } | null>(null);
  const [requestLimit, setRequestLimit] = useState<string | null>(null);
  /** 違うコードを送った回数。揺れのアニメーションを毎回やり直すため、マスの key に使う */
  const [failures, setFailures] = useState(0);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** コードは合ったが、管理者の承認を待っている（初めてのログインで、承認が要る設定のとき） */
  const [awaitingApproval, setAwaitingApproval] = useState(false);

  async function login(value: string) {
    if (pending) return;
    setPending(true);
    setError(null);
    setNotice(null);
    const result = await safe(browserApi.auth.login({ code: value, locale }));
    if (result.error === null) {
      enterApp(result.data, safeNextPath(new URLSearchParams(window.location.search).get('next')));
      return;
    }
    setPending(false);
    const code = isDefinedError(result.error) ? result.error.code : null;
    if (code === 'APPROVAL_PENDING') {
      setAwaitingApproval(true);
      return;
    }
    const rejected = code === 'LOGIN_FAILED';
    setError({ message: errorMessage(result.error, 'checkLimit'), guide: '', rejected });
    if (!rejected) return;
    setCode('');
    setFailures((n) => n + 1);
  }

  async function resend(send: () => Promise<unknown>) {
    setError(null);
    setNotice(null);
    setRequestLimit(null);
    const result = await safe(send());
    if (result.error === null) {
      setCode('');
      setNotice(t('codeResent'));
    } else {
      const message = errorMessage(result.error, 'requestLimit');
      if (isLoginLimit(result.error)) setRequestLimit(message);
      else setError({ message, guide: refusalGuide(result.error), rejected: false });
    }
  }

  if (awaitingApproval) {
    return (
      <div role="status" className={form}>
        <p>{t('awaitingApproval')}</p>
      </div>
    );
  }

  return (
    <ClientForm
      className={form}
      onSubmit={(event) => {
        event.preventDefault();
        void login(code);
      }}
    >
      <p className="m-0">{description}</p>
      <div key={failures}>
        <CodeInput
          length={LOGIN_CODE_LENGTH}
          label={t('code')}
          value={code}
          onValueChange={(value) => {
            setCode(value);
            if (value !== '') setError(null);
          }}
          onComplete={(value) => void login(value)}
          invalid={error?.rejected ?? false}
          readOnly={pending}
        />
      </div>
      {error && <LoginAlert message={error.message} guide={error.guide} />}
      {requestLimit && (
        <p role="alert" className="text-danger">
          {requestLimit}
        </p>
      )}
      <Button type="submit" tone="primary" disabled={pending || code.length < LOGIN_CODE_LENGTH}>
        <LogInIcon />
        {t('submit')}
      </Button>
      <p aria-live="polite" className="m-0 text-meta text-muted empty:hidden">
        {pending ? t('checking') : (notice ?? '')}
      </p>
      <div className="flex flex-col gap-1 text-meta">
        <p className="text-muted">{t('spamHint')}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {'startHref' in again ? (
            // API が ID プロバイダーへ移すので、先読みする Link にしない
            <a href={again.startHref} className={textLink}>
              {t('ssoAgain')}
            </a>
          ) : (
            <>
              <ResendButton
                limited={requestLimit !== null}
                disabled={pending}
                onResend={() => void resend(again.resend)}
              />
              <button
                type="button"
                className={textButton}
                aria-disabled={pending}
                onClick={() => !pending && again.onChangeEmail()}
              >
                {t('changeEmail')}
              </button>
            </>
          )}
        </div>
      </div>
    </ClientForm>
  );
}

/** コードを送り直すボタン。送信回数の上限を案内している間は、通常の秒読みを隠す */
function ResendButton({
  limited,
  disabled,
  onResend,
}: {
  limited: boolean;
  disabled: boolean;
  onResend: () => void;
}) {
  const t = useTranslations('LoginForm');
  const [cooldown, setCooldown] = useState(RESEND_COOLDOWN_SECONDS);
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  const resendable = cooldown === 0 && !disabled;
  return (
    <button
      type="button"
      className={textButton}
      aria-disabled={!resendable}
      onClick={() => {
        if (!resendable) return;
        setCooldown(RESEND_COOLDOWN_SECONDS);
        onResend();
      }}
    >
      {cooldown > 0 && !limited ? t('resendIn', { cooldown }) : t('resend')}
    </button>
  );
}
