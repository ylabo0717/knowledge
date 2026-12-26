'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { Button } from '../../../components/ui/button';
import { DownloadIcon, MaximizeIcon } from '../../../components/ui/icons';
import type { AttachmentDetail } from '../../../lib/api';
import { formatBytes, HTML_FRAME, kindLabel } from '../../../lib/file-cards';
import { linkButton, noteMeta } from '../../styles';

/**
 * HTML のビューア。画面いっぱいの枠に表示し、「全画面」でヘッダーも隠す（スライドの発表に使う）。
 * スライドを矢印のキーですぐ送れるよう、開いたときと全画面にしたときは、枠の中にフォーカスを置く
 */
export function HtmlViewer({ file }: { file: AttachmentDetail }) {
  const t = useTranslations('AttachmentViewer');
  const tCards = useTranslations('BodyCards');
  const frame = useRef<HTMLIFrameElement>(null);
  const focusFrame = () => frame.current?.focus();
  useEffect(() => frame.current?.focus(), []);
  return (
    <article className="html-viewer">
      <div className={`${noteMeta} py-3`}>
        <h1 className="m-0 break-all text-fg text-lead">{file.filename}</h1>
        <span>
          {kindLabel(file.contentType, tCards)} · {formatBytes(file.size)}
        </span>
        <span className="ml-auto flex flex-wrap gap-2">
          <a href={file.url} download className={linkButton('default', 'small')}>
            <DownloadIcon />
            {t('download')}
          </a>
          <Button
            size="small"
            onClick={() => {
              void frame.current?.requestFullscreen().then(focusFrame);
            }}
          >
            <MaximizeIcon />
            {t('fullscreen')}
          </Button>
        </span>
      </div>
      <iframe
        ref={frame}
        className="html-embed-frame"
        src={HTML_FRAME.src(file.id)}
        sandbox={HTML_FRAME.sandbox}
        title={file.filename}
        onLoad={focusFrame}
      />
    </article>
  );
}
