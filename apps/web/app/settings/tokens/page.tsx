import { REVOKED_TOKEN_LISTED_DAYS } from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { KeyIcon } from '../../../components/ui/icons';
import { ClientMessages } from '../../../i18n/client-messages';
import type { ApiToken, RevokedToken } from '../../../lib/api';
import { forPage, serverApi } from '../../../lib/api-server';
import { headingTitle } from '../../../lib/page-title';
import { canWriteNotes, isExpired, permissionLabel } from '../../../lib/token-display';
import { revertPath } from '../../../lib/token-writes';
import { useNoteWords } from '../../../lib/use-note-words';
import { EmptyState } from '../../empty-state';
import { PageHeader } from '../../page-header';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { actionLink, card, expiredBadge, noteList, noteMeta } from '../../styles';
import { AiReviewSetup } from './ai-review-setup';
import { IssueToken } from './issue-token';
import { RevokeTokenButton } from './revoke-token-button';

export const generateMetadata = headingTitle('Tokens');

/**
 * AI とつなぐ（MCP）。AI エージェントやスクリプトに渡す API トークンを発行し、つなぎ方を見せる。発行したトークンは、一覧で確かめ、失効させる。
 * トークンの管理は画面のログインからだけできる（API はトークンでの管理を断る）。ログインが要る
 */
export default function TokensPage() {
  const t = useTranslations('Tokens');
  return (
    // 登録を解く前に始まっていたエージェントの操作の結果にも、この画面の部品を出さない
    <main data-agent-hidden="">
      <PageHeader
        title={t('title')}
        back={{ href: '/settings', label: t('back') }}
        guide={t('guide')}
      />
      <SkeletonWhenSlow kind="page" content={Tokens()} />
    </main>
  );
}

async function Tokens() {
  const t = await getTranslations('Tokens');
  const api = await serverApi();
  const [{ tokens, revoked }, me] = await Promise.all([
    forPage('/settings/tokens', api.me.tokens.list()),
    forPage('/settings/tokens', api.me.get()),
  ]);
  const now = new Date();
  const revokedWriters = revoked.filter(({ scopes }) => canWriteNotes(scopes));
  return (
    <>
      {tokens.length > 0 && (
        <a href="#token-list" className={actionLink}>
          {t('manage')}
        </a>
      )}
      <ClientMessages
        names={[
          'AiReviewSetup',
          'CopyButton',
          'IssueToken',
          'ClaudeDesktop',
          'McpGuide',
          'TokenPermission',
        ]}
      >
        <IssueToken admin={me.role === 'admin'} />
        <AiReviewSetup />
      </ClientMessages>
      <section aria-labelledby="token-list">
        <h2 id="token-list" tabIndex={-1}>
          {t('issued')}
        </h2>
        {tokens.length === 0 ? (
          <EmptyState icon={<KeyIcon />}>{t('none')}</EmptyState>
        ) : (
          <>
            <p>{t('revokeUnused')}</p>
            <ClientMessages names={['RevokeToken']}>
              <TokenList tokens={tokens} now={now} />
            </ClientMessages>
          </>
        )}
      </section>
      {revokedWriters.length > 0 && (
        <section aria-labelledby="revoked-tokens">
          <h2 id="revoked-tokens">{t('revoked')}</h2>
          <p>{t('revokedGuide', { days: REVOKED_TOKEN_LISTED_DAYS })}</p>
          <RevokedList tokens={revokedWriters} />
        </section>
      )}
    </>
  );
}

/** 発行したトークンの一覧。狭い画面でも「失効」が隠れないよう、表にせず 1 件ずつのカードにする */
function TokenList({ tokens, now }: { tokens: ApiToken[]; now: Date }) {
  const tPermission = useTranslations('TokenPermission');
  const t = useTranslations('Tokens');
  return (
    <ul className={noteList}>
      {tokens.map((token) => {
        const permission = permissionLabel(token.scopes, tPermission);
        const lastUsed =
          token.lastUsedAt === null ? t('unused') : <DateTime key="used" iso={token.lastUsedAt} />;
        return (
          <TokenCard
            key={token.id}
            name={token.name}
            badge={isExpired(token, now) && <span className={expiredBadge}>{t('expired')}</span>}
            facts={[
              [t('permission'), permission],
              [t('created'), <DateTime key="created" iso={token.createdAt} />],
              [t('lastUsed'), lastUsed],
              [
                t('expiration'),
                token.expiresAt === null ? (
                  t('never')
                ) : (
                  <DateTime key="expires" iso={token.expiresAt} />
                ),
              ],
              [t('id'), token.id],
            ]}
          >
            {canWriteNotes(token.scopes) && <RevertLink token={token} />}
            <RevokeTokenButton tokenId={token.id} name={token.name} headingId="token-list">
              <span className="block">
                {t('permission')} {permission}
              </span>
              <span className="block">
                {t('lastUsed')} {lastUsed}
              </span>
              <span className="mb-2 block wrap-anywhere">
                {t('id')} {token.id}
              </span>
            </RevokeTokenButton>
          </TokenCard>
        );
      })}
    </ul>
  );
}

/** 失効したトークン。漏れたトークンを先に失効させてからでも、書き込みを戻せるようにする */
function RevokedList({ tokens }: { tokens: RevokedToken[] }) {
  const t = useTranslations('Tokens');
  return (
    <ul className={noteList}>
      {tokens.map((token) => (
        <TokenCard
          key={token.id}
          name={token.name}
          facts={[
            [
              t('lastUsed'),
              token.lastUsedAt === null ? (
                t('unused')
              ) : (
                <DateTime key="used" iso={token.lastUsedAt} />
              ),
            ],
            [t('revokedAt'), <DateTime key="revoked" iso={token.revokedAt} />],
            [t('id'), token.id],
          ]}
        >
          <RevertLink token={token} />
        </TokenCard>
      ))}
    </ul>
  );
}

/** トークンの 1 件。名前の下に項目（facts）を並べ、操作（children）は広い画面では右、狭い画面では下に置く */
function TokenCard({
  name,
  badge,
  facts,
  children,
}: {
  name: string;
  badge?: ReactNode;
  facts: readonly (readonly [label: string, value: ReactNode])[];
  children: ReactNode;
}) {
  return (
    <li
      className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-3 sm:flex-nowrap ${card}`}
    >
      <div className="min-w-0">
        <h3 className="m-0 wrap-anywhere text-body">
          {name}
          {badge}
        </h3>
        <dl className={`${noteMeta} mt-1 mb-0`}>
          {facts.map(([label, value]) => (
            <div key={label} className="flex gap-1.5">
              <dt className="shrink-0">{label}</dt>
              <dd className="m-0 text-fg">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {/* 幅の上限は、失敗の文をボタンの下に折り返し、名前の幅を残すため */}
      <div className="flex flex-wrap items-center gap-3 sm:max-w-72 sm:shrink-0">{children}</div>
    </li>
  );
}

/** トークンの書き込みをまとめて戻す画面へのリンク */
function RevertLink({ token }: { token: ApiToken }) {
  const t = useTranslations('Tokens');
  return (
    <Link
      href={revertPath(token.id)}
      aria-label={t('revertToken', { name: token.name })}
      className={`${actionLink} whitespace-nowrap`}
    >
      {t('revert')}
    </Link>
  );
}

function DateTime({ iso }: { iso: string }) {
  const { formatDateTime } = useNoteWords();
  return <time dateTime={iso}>{formatDateTime(iso)}</time>;
}
