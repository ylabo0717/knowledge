'use client';

import { useLocale, useTranslations } from 'next-intl';
import { DownloadButton } from './download-button';

/** Claude Desktop に入れる拡張ファイルを作って保存する。url は MCP の接続先 */
export function ClaudeDesktop({ url }: { url: string }) {
  const t = useTranslations('ClaudeDesktop');
  const locale = useLocale();

  async function make() {
    // 使う人だけが読めばよいので、押してから読む
    const [{ claudeDesktopExtension }, response] = await Promise.all([
      import('../../../lib/claude-desktop'),
      fetch('/claude-desktop/server.mjs'),
    ]);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return claudeDesktopExtension(url, locale, await response.text(), {
      description: t('description'),
      urlTitle: t('urlTitle'),
      urlDescription: t('urlDescription'),
      tokenTitle: t('tokenTitle'),
      tokenDescription: t('tokenDescription'),
    });
  }

  return (
    <>
      <h3>Claude Desktop</h3>
      <p>{t('install')}</p>
      <DownloadButton
        make={make}
        name="knowledge.mcpb"
        label={t('download')}
        failure={t('failed')}
      />
      <p>{t('configure')}</p>
      <p>{t('data')}</p>
    </>
  );
}
