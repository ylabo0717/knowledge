import { SSO_START_PATH, ssoFailure } from '@knowledge/contract';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LogInIcon } from '../../components/ui/icons';
import { afterLoginPath } from '../../lib/after-login';
import { API_PREFIX } from '../../lib/api';
import { serverApi } from '../../lib/api-server';
import { chosenLocale, LOCALE_COOKIE } from '../../lib/locale';
import { safeNextPath } from '../../lib/next-path';
import { form, linkButton } from '../styles';
import { LoginForm, SsoLinkForm } from './login-form';

export type LoginSearchParams = Promise<
  Partial<Record<'next' | 'sso' | 'confirm', string | string[]>>
>;

/**
 * 設定してある方式だけを出す。SSO があれば先に置き、メールのコードは下に続ける。
 * もうログインしている人には出さず、戻り先（?next=）へ移す。重要な操作の前の本人確認（?confirm=1）なら、もう一度ログインさせる
 */
export async function LoginMethods({ searchParams }: { searchParams: LoginSearchParams }) {
  const api = await serverApi();
  const [t, tForm, params, me, methods, chosen] = await Promise.all([
    getTranslations('Login'),
    getTranslations('LoginForm'),
    searchParams,
    // ログインしていなければ 401。届かなかったときも、ログインの画面を出す
    api.me.get().catch(() => null),
    api.auth.methods(),
    cookies().then((jar) => chosenLocale(jar.get(LOCALE_COOKIE)?.value)),
  ]);
  const next = safeNextPath(typeof params.next === 'string' ? params.next : null);
  const confirm = params.confirm === '1';
  const failure = ssoFailure.safeParse(params.sso);
  // 共用の端末などで、ほかの人がログインしたまま SSO から戻っても、確認コードを入力できるようにする
  if (me !== null && !confirm && failure.data !== 'link_code') {
    redirect(afterLoginPath(me, next));
  }
  const notice = confirm && <p>{t('confirm')}</p>;
  if (!methods.sso) {
    return (
      <>
        {notice}
        <LoginForm chosen={chosen} />
      </>
    );
  }
  const start = new URLSearchParams({
    next,
    ...(chosen && { locale: chosen }),
    ...(confirm && { confirm: '1' }),
  });
  const startHref = `${API_PREFIX}${SSO_START_PATH}?${start}`;
  // SSO での確認は済んでいるので、ほかの方式は出さずにコードだけを求める
  if (failure.data === 'link_code') return <SsoLinkForm chosen={chosen} startHref={startHref} />;
  return (
    <div className="flex flex-col gap-6">
      <div className={form}>
        {notice}
        {failure.success && (
          <p
            role={failure.data === 'pending' ? 'status' : 'alert'}
            className={failure.data === 'pending' ? undefined : 'text-danger'}
          >
            {failure.data === 'pending'
              ? tForm(methods.mail ? 'awaitingApproval' : 'awaitingApprovalWithoutMail')
              : t(`ssoFailures.${failure.data}`)}
          </p>
        )}
        <div>
          {/* API が ID プロバイダーへ移すので、先読みする Link にしない */}
          <a href={startHref} className={`${linkButton('primary')} box-border`}>
            <LogInIcon />
            {t('sso')}
          </a>
        </div>
      </div>
      {methods.code && (
        <section className="flex flex-col gap-3 border-border border-t pt-6">
          <LoginForm chosen={chosen} alternative />
        </section>
      )}
    </div>
  );
}
