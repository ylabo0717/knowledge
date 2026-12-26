import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DownloadIcon } from '../../../components/ui/icons';
import { ClientMessages } from '../../../i18n/client-messages';
import { forPage, serverApi } from '../../../lib/api-server';
import { formatBytes, kindLabel, viewerPages } from '../../../lib/file-cards';
import { dataTitle } from '../../../lib/page-title';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { linkButton, noteMeta, notice } from '../../styles';
import { HtmlViewer } from './html-viewer';
import { PdfViewer } from './pdf-viewer';

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  return dataTitle((await serverApi()).attachments.get({ id }).then((file) => file.filename));
}

/**
 * 添付ファイルの画面。本文の PDF・Word・PowerPoint のカードと、HTML の「大きく表示」から移る。HTML は画面いっぱいに表示する。PDF はジョブ処理が読み終えていれば、Word と PowerPoint は PDF に変換し終えていればページを並べて見せ（前に読んでいたページから）、
 * どのファイルでもダウンロードできる。読めるのは API が添付ファイルを読ませる人だけ（読めなければ 404）。ログインが要る
 */
export default function AttachmentPage({ params }: { params: Params }) {
  return (
    <main>
      <ClientMessages names={['AttachmentViewer', 'BodyCards']}>
        <SkeletonWhenSlow kind="page" content={AttachmentView({ params })} />
      </ClientMessages>
    </main>
  );
}

async function AttachmentView({ params }: { params: Params }) {
  const t = await getTranslations('Attachment');
  const tCards = await getTranslations('BodyCards');
  const { id } = await params;
  const path = `/attachments/${encodeURIComponent(id)}`;
  const api = await serverApi();
  const file = await forPage(path, api.attachments.get({ id }));
  if (file.contentType === 'text/html') return <HtmlViewer file={file} />;
  // 中身を読めたかを見せるのは PDF だけ。Word と PowerPoint は表示用の PDF の状態を見せ、ほかの種類は名前と大きさとダウンロードだけを出す
  const content = file.contentType === 'application/pdf' ? file.content : null;
  const pages = viewerPages(file);
  const meta = [
    kindLabel(file.contentType, tCards),
    pages === null ? null : tCards('pages', { pageCount: pages.pageCount }),
    formatBytes(file.size),
  ].filter((part) => part !== null);
  return (
    <article>
      <h1 className="break-all">{file.filename}</h1>
      <div className={`${noteMeta} mb-6`}>
        <span>{meta.join(' · ')}</span>
        <a href={file.url} download className={linkButton('default', 'small')}>
          <DownloadIcon />
          {t('download')}
        </a>
      </div>
      {pages !== null && <PdfViewer id={file.id} url={pages.pdfUrl} />}
      {content?.status === 'pending' && <p className={notice}>{t('pending')}</p>}
      {content?.status === 'unreadable' && <p className={notice}>{t('unreadable')}</p>}
      {file.preview?.status === 'pending' && <p className={notice}>{t('previewPending')}</p>}
      {file.preview?.status === 'unavailable' && (
        <p className={notice}>{t('previewUnavailable')}</p>
      )}
    </article>
  );
}
