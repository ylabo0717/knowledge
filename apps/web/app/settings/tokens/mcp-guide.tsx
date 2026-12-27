'use client';

import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { API_PREFIX } from '../../../lib/api';
import { mcpSetup, TOKEN_VARIABLE } from '../../../lib/mcp-setup';
import { actionLink, copyValue } from '../../styles';
import { CopyButton } from './copy-button';

const subscribe = () => () => {};

/** AI エージェントを MCP でつなぐ手順と、そのあとに、同じトークンで API を使う方法。発行したばかりのトークン（secret）があれば、ヘッダーに入れて出す */
export function McpGuide({ secret }: { secret: string | null }) {
  const t = useTranslations('McpGuide');
  // オリジンはブラウザーでしか分からないので、サーバーでの描画では空にしておく
  const origin = useSyncExternalStore(
    subscribe,
    () => window.location.origin,
    () => '',
  );
  const setup = mcpSetup(origin, secret, t('placeholder'));
  return (
    <>
      <section aria-labelledby="mcp-guide">
        <h2 id="mcp-guide">{t('title')}</h2>
        <p>{secret === null ? t('before', { placeholder: t('placeholder') }) : t('after')}</p>
        <h3>Claude Code</h3>
        <p>{t('plugin')}</p>
        <CopyRow value={setup.plugin} label={t('copyPlugin')} />
        <p>{t('pluginConfigure')}</p>
        <CopyRow value={setup.pluginConfigure} label={t('copyConfigure')} />
        <p>{t('pluginReplace')}</p>
        <p>{t('pluginUpdate')}</p>
        <p>{t('connectOnly', { variable: TOKEN_VARIABLE })}</p>
        <CopyRow value={setup.claudeCode} label={t('copyCommand')} />
        <h3>{t('others')}</h3>
        <p>{t('http')}</p>
        <div className="grid gap-2">
          <CopyRow value={setup.url} label={t('copyUrl')} />
          <CopyRow value={setup.header} label={t('copyHeader')} />
        </div>
        <h3>{t('verify')}</h3>
        <p>{t('verifyCall')}</p>
        <p>{t('verifyUsage')}</p>
        <details className="wrap-anywhere">
          <summary>{t('writing')}</summary>
          <p>{t('createDraft')}</p>
          <p>{t('retryDraft')}</p>
          <p>{t('publishDraft')}</p>
          <p>{t('restricted')}</p>
        </details>
      </section>
      <section aria-labelledby="api-guide">
        <h2 id="api-guide">{t('apiTitle')}</h2>
        <p>{t('api')}</p>
        <CopyRow value={setup.apiUrl} label={t('copyApiUrl')} />
        {/* 発行したトークンの値はこの画面を離れると二度と出せないので、新しいタブで開く */}
        <p>
          <a
            href={`${API_PREFIX}/openapi.json`}
            target="_blank"
            rel="noopener"
            className={actionLink}
          >
            {t('openSpec')}
          </a>
        </p>
      </section>
    </>
  );
}

function CopyRow({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className={copyValue}>{value}</code>
      {/* 値が変わったら「コピーしました」を消す */}
      <CopyButton key={value} value={value} label={label} />
    </div>
  );
}
