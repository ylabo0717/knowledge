'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { DownloadIcon } from '../../../components/ui/icons';
import { Failure } from '../../failure-message';

/** Claude Desktop に入れる拡張ファイルを作って保存する。url は MCP の接続先 */
export function ClaudeDesktop({ url }: { url: string }) {
  const t = useTranslations('ClaudeDesktop');
  const locale = useLocale();
  const [failed, setFailed] = useState(false);

  async function download() {
    setFailed(false);
    try {
      // 使う人だけが読めばよいので、押してから読む
      const [{ claudeDesktopExtension }, response] = await Promise.all([
        import('../../../lib/claude-desktop'),
        fetch('/claude-desktop/server.mjs'),
      ]);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const file = await claudeDesktopExtension(url, locale, await response.text(), {
        description: t('description'),
        urlTitle: t('urlTitle'),
        urlDescription: t('urlDescription'),
        tokenTitle: t('tokenTitle'),
        tokenDescription: t('tokenDescription'),
      });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = 'knowledge.mcpb';
      link.click();
      // すぐに消すと、保存が始まる前に読めなくなるブラウザーがある。画面を離れれば消える小さなものなので、残しておく
    } catch {
      setFailed(true);
    }
  }

  return (
    <>
      <h3>Claude Desktop</h3>
      <p>{t('install')}</p>
      <Button onClick={download}>
        <DownloadIcon />
        {t('download')}
      </Button>
      {failed && <Failure className="mt-2">{t('failed')}</Failure>}
      <p>{t('configure')}</p>
      <p>{t('data')}</p>
    </>
  );
}
