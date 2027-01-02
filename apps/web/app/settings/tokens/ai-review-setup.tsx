'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { guidePath } from '../../../lib/help';
import { textLink } from '../../styles';
import { CopyRow } from './copy-button';
import { DownloadButton } from './download-button';

/**
 * 編集画面の「AI レビュー」（app/notes/note-review.tsx）を使うための、連携プログラムと拡張機能の入れ方。
 * 編集画面には、入れた人にだけ入口を出すので、あることを知らせるのはここと「使い方」だけ
 */
export function AiReviewSetup() {
  const t = useTranslations('AiReviewSetup');
  const locale = useLocale();

  async function make() {
    // 使う人だけが読めばよいので、押してから読む
    const { aiReviewKit } = await import('../../../lib/ai-review-kit');
    return aiReviewKit(location.origin, locale);
  }

  return (
    <section aria-labelledby="ai-review">
      <h2 id="ai-review">{t('title')}</h2>
      <p>{t('lead')}</p>
      <ol>
        <li>{t('login')}</li>
        <li>
          {t('unzip')}
          <div className="my-2">
            <DownloadButton
              make={make}
              name="knowledge-ai-review.zip"
              label={t('download')}
              failure={t('failed')}
            />
          </div>
        </li>
        <li>
          {t('install')}
          <div className="my-2">
            <CopyRow value="node install.mjs" label={t('copy')} />
          </div>
        </li>
        <li>{t('extension')}</li>
      </ol>
      <p>
        {t.rich('guide', {
          a: (text) => (
            <Link href={guidePath('ai-review')} className={textLink}>
              {text}
            </Link>
          ),
        })}
      </p>
    </section>
  );
}
