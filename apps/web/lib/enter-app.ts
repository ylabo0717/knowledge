import type { Locale } from 'next-intl';
import { afterLoginPath } from './after-login';
import { rememberLocale } from './locale';
import { tellSignedIn } from './signed-in';
import { leaveUnasked } from './unsaved-mark';

/** ログインできたあと、本人が選んだ言語で next を開く。新しいセッションの Cookie で描画し直すため、ページごと読み込む */
export function enterApp(
  me: { id: string; profileConfirmed: boolean; locale: Locale | null },
  next: string,
): void {
  tellSignedIn(me.id);
  if (me.locale !== null) rememberLocale(me.locale);
  leaveUnasked();
  window.location.replace(afterLoginPath(me, next));
}
