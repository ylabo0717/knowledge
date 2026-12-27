'use client';

import { useLocale, useTranslations } from 'next-intl';
import { localeNames, locales, rememberLocale } from '../../lib/locale';
import { leaveUnasked } from '../../lib/unsaved-mark';
import { touchTarget } from '../styles';

/**
 * ログインの画面の言語の切り替え。選んだ言語はこの端末に残し、ログインのコードのメールにも使う。
 * 本人がまだ言語を選んでいなければ、ログインしたときに本人の言語にもなる（login-form.tsx）
 */
export function LanguageSwitch() {
  const t = useTranslations('LanguageSwitch');
  const current = useLocale();
  return (
    <fieldset className="m-0 mt-6 flex gap-4 border-0 p-0 text-meta">
      <legend className="sr-only">{t('label')}</legend>
      {locales.map((locale) => (
        <button
          key={locale}
          type="button"
          lang={locale}
          aria-pressed={locale === current}
          className={`${touchTarget} cursor-pointer border-0 bg-transparent p-0 text-accent hover:underline aria-pressed:cursor-default aria-pressed:font-bold aria-pressed:text-fg aria-pressed:no-underline`}
          onClick={() => {
            rememberLocale(locale);
            if (locale === current) return;
            leaveUnasked();
            window.location.reload();
          }}
        >
          {localeNames[locale]}
        </button>
      ))}
    </fieldset>
  );
}
