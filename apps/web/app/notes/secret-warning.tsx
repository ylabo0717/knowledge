import { useTranslations } from 'next-intl';
import type { SecretScan } from '../../lib/api';

/** 秘密情報の警告。見つけたもの（行・種類・値を伏せた抜粋）と、本文が長すぎて調べきれなかったことを分けて出す */
export function SecretWarning({ secrets }: { secrets: SecretScan }) {
  const t = useTranslations('SecretWarning');
  return (
    <>
      {secrets.findings.length > 0 && (
        <>
          <p className="mt-0 mb-2">{t('found')}</p>
          <ul className="mt-0 mb-2">
            {secrets.findings.map((s) => (
              <li key={`${s.line}-${s.ruleId}`}>
                {t.rich('item', {
                  line: s.line,
                  description: s.description,
                  excerpt: s.excerpt,
                  code: (text) => <code>{text}</code>,
                })}
              </li>
            ))}
          </ul>
        </>
      )}
      {!secrets.complete && <p className="mt-0 mb-2">{t('incomplete')}</p>}
    </>
  );
}
