import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { NextRequest } from 'next/server';
import { afterLoginPath } from '../../../lib/after-login';
import { forPage, serverApi } from '../../../lib/api-server';
import { LOCALE_COOKIE, LOCALE_MAX_AGE } from '../../../lib/locale';
import { safeNextPath } from '../../../lib/next-path';

/**
 * SSO でログインしたあとに API が移してくる先。表示名をまだ決めていなければ初回の画面へ、決めていれば戻り先（?next=）へ移す。
 * 本人が選んだ言語を Cookie に写し、移った先からその言語で出す
 */
export async function GET(request: NextRequest) {
  const next = safeNextPath(request.nextUrl.searchParams.get('next'));
  const me = await forPage(next, (await serverApi()).me.get());
  if (me.locale !== null) {
    // セッションの Cookie と同じく Secure にする（ブラウザーは http://localhost でも受け付ける）
    const options = { path: '/', maxAge: LOCALE_MAX_AGE, sameSite: 'lax', secure: true } as const;
    (await cookies()).set(LOCALE_COOKIE, me.locale, options);
  }
  redirect(afterLoginPath(me, next));
}
