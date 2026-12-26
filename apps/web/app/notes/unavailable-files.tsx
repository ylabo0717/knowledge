import { useTranslations } from 'next-intl';
import type { UnavailableFile } from '../../lib/unavailable-files';
import { alert } from '../styles';

/**
 * 本文が使っているのに表示できない添付の案内。編集できる人（持ち主と共同編集者）にだけ、読む画面と書く画面のプレビューで出す。
 * 資料の中身や持ち主は出さず、本文に書いた名前だけを並べる。下書きは書き換えない
 */
export function UnavailableFiles({ files }: { files: UnavailableFile[] }) {
  const t = useTranslations('UnavailableFiles');
  if (files.length === 0) return null;
  return (
    <div role="note" className={`${alert} mb-4 print:hidden`}>
      <p className="mt-0 mb-2">{t('guide', { files: files.length })}</p>
      <ul className="my-0">
        {files.map((file) => (
          <li key={file.id}>{file.name}</li>
        ))}
      </ul>
    </div>
  );
}
