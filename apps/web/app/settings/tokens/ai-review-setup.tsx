'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { DownloadIcon } from '../../../components/ui/icons';
import { guidePath } from '../../../lib/help';
import { saveFile } from '../../../lib/save-file';
import { Failure } from '../../failure-message';
import { textLink } from '../../styles';
import { CopyRow } from './copy-button';

/**
 * 編集画面の「AI レビュー」（app/notes/note-review.tsx）を使うための、連携プログラムと拡張機能の入れ方。
 * 編集画面には、入れた人にだけ入口を出すので、あることを知らせるのはここと「使い方」だけ
 */
export function AiReviewSetup() {
  const t = useTranslations('AiReviewSetup');
  const locale = useLocale();
  const [failed, setFailed] = useState(false);

  async function download() {
    setFailed(false);
    try {
      // 使う人だけが読めばよいので、押してから読む
      const { aiReviewKit } = await import('../../../lib/ai-review-kit');
      saveFile(await aiReviewKit(location.origin, locale), 'knowledge-ai-review.zip');
    } catch {
      setFailed(true);
    }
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
            <Button onClick={download}>
              <DownloadIcon />
              {t('download')}
            </Button>
            {failed && <Failure className="mt-2">{t('failed')}</Failure>}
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
