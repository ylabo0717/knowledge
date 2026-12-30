import { useFormatter, useTranslations } from 'next-intl';
import type { SecretScan } from '../../lib/api';

type SecretFinding = SecretScan['findings'][number];

/**
 * 秘密情報の警告。見つけたもの（場所・種類・値を伏せた抜粋）と、調べきれなかったことを分けて出す。
 * past は、公開にすると読めるようになる、以前のバージョンも調べた結果か
 */
export function SecretWarning({ secrets, past = false }: { secrets: SecretScan; past?: boolean }) {
  const t = useTranslations('SecretWarning');
  const format = useFormatter();
  // 以前のバージョンには同じ行が続けて残りやすいので、同じ見え方のものは 1 行にまとめ、番号をすべて並べる
  const items = new Map<string, { finding: SecretFinding; revisions: number[] }>();
  for (const finding of secrets.findings) {
    const { revision, place, line, ruleId, excerpt } = finding;
    const key = JSON.stringify([revision === null, place, line, ruleId, excerpt]);
    const item = items.get(key) ?? { finding, revisions: [] };
    if (revision !== null) item.revisions.push(revision);
    items.set(key, item);
  }
  return (
    <>
      {items.size > 0 && (
        <>
          <p className="mt-0 mb-2">{t('found')}</p>
          <ul className="mt-0 mb-2">
            {[...items].map(([key, { finding, revisions }]) => {
              // 同じ行で 2 つ見つかった版は、番号を 1 度だけ出す
              const numbers = [...new Set(revisions)];
              return (
                <li key={key}>
                  {t.rich('item', {
                    count: numbers.length,
                    revisions: format.list(numbers.map(String)),
                    place: finding.place,
                    line: finding.line,
                    description: finding.description,
                    excerpt: finding.excerpt,
                    code: (text) => <code>{text}</code>,
                  })}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {!secrets.complete && (
        <p className="mt-0 mb-2">{t('incomplete', { past: past ? 'yes' : 'no' })}</p>
      )}
    </>
  );
}
