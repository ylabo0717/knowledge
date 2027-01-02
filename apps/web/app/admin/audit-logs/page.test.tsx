import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../i18n/testing';

const person = (handle: string, displayName: string) => ({
  id: `u-${handle}`,
  handle,
  displayName,
  disabled: false,
});
const log = (action: string, detail: string | null = null) => ({
  id: action + detail,
  action,
  actor: person('alice', 'アリス'),
  targetId: 'u-bob',
  targetUser: person('bob', 'ボブ'),
  detail,
  at: '2026-12-25T10:00:00+09:00',
});
const logs = [
  log('user.disabled'),
  log('user.enabled'),
  log('user.access_revoked'),
  log('user.approved'),
  log('user.notes_transferred', '{"to":"carol","count":0,"bookIds":["b-1"]}'),
  log('user.role_changed', 'admin'),
  log('user.role_changed', 'member'),
  log('user.notes_transferred', '{"to":"carol","count":3}'),
  log('settings.login_changed'),
  log('settings.mail_changed'),
  log('settings.sso_changed'),
  log('settings.semantic_search_changed'),
  log('settings.announcement_changed'),
  log('settings.announcement_changed', '{"previous":"","message":"停止"}'),
  log(
    'settings.announcement_changed',
    '{"previous":"停止","message":"延期","previousExpiresAt":"2027-01-02T01:10:00Z","expiresAt":"2027-01-02T02:20:00Z"}',
  ),
  log('settings.announcement_changed', '{"previous":"延期","message":""}'),
  log(
    'settings.announcement_changed',
    '{"previous":"予定","message":"予定","previousExpiresAt":"2026-12-25T02:00:00Z"}',
  ),
  log(
    'settings.announcement_changed',
    '{"previous":"再度","message":"再度","previousExpiresAt":"2026-12-25T01:00:00Z"}',
  ),
  log('user.notes_transferred', '{"to":"carol","count":1,"noteIds":["n-1"]}'),
  log('settings.site_guide_changed', '{"ja":"a","en":"b"}'),
  log('settings.usage_records_changed'),
  log('settings.mail_template_changed', '{"kind":"approved"}'),
  { ...log('user.login_blocked'), actor: null },
  log('user.sso_linked', 'https://idp.example.com'),
  log('user.login_link_used'),
  log('token.issued', '検索用'),
  log('token.revoked', '検索用'),
  log('notes.exported'),
  log('notes.exported', 'own'),
  { ...log('user.role_changed', 'admin'), actor: null },
  { ...log('user.approved'), actor: null },
  // バックアップから戻して、いなくなった人
  { ...log('token.issued', '戻す前'), actor: null },
];
const list = vi.fn(async () => ({ logs, nextCursor: 'more' }));
vi.mock('server-only', () => ({}));
vi.mock('../../../lib/api-server', () => ({
  forAdminPage: (_path: string, result: Promise<unknown>) => result,
  serverApi: async () => ({
    admin: { auditLogs: list },
  }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
}));

vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
}));

import AuditLogsPage from './page';

it('ユーザーへの操作と設定の変更を、それぞれの文で出す', async () => {
  const { prelude } = await prerender(
    <WithMessages>
      <AuditLogsPage searchParams={Promise.resolve({})} />
    </WithMessages>,
  );
  const text = (await new Response(prelude).text()).replace(/<[^>]*>/g, '');
  expect(text.match(/お知らせを公開/g)).toHaveLength(2);
  expect(text).toContain('お知らせの終了日時を変更');
  for (const sentence of [
    'ボブを無効に変更',
    'ボブを有効に変更',
    'ボブのログインとトークンを失効',
    'ボブを承認',
    'ボブの本 1 冊の持ち主を @carol に変更',
    'b-1',
    'ボブの役割を「管理者」に変更',
    'ボブの役割を「一般」に変更',
    'ボブのノート 3 件の持ち主を @carol に変更',
    'ログインの設定を変更',
    'メールの設定を変更',
    'SSO の設定を変更',
    '意味検索の設定を変更',
    'お知らせを変更',
    'お知らせを公開',
    'お知らせを差し替え',
    'お知らせを撤去',
    '変更前の文',
    '延期',
    '変更前の終了日時',
    '変更後の終了日時',
    '10:10:00',
    '11:20:00',
    'n-1',
    '利用状況の記録の設定を変更',
    'メールの文面を変更（承認の完了）',
    '不明ボブのログインを一時停止（コードの間違いが続いた）',
    'SSO のアカウント（https://idp.example.com）と連携',
    'サーバーで発行したリンクでログイン',
    'API トークン「検索用」を発行',
    'API トークン「検索用」を失効',
    '公開ノートをまとめて書き出し',
    '自分のノートを書き出し',
    '設定（ADMIN_EMAILS）ボブの役割を「管理者」に変更',
    '設定（ADMIN_EMAILS）ボブを承認',
    '不明API トークン「戻す前」を発行',
  ]) {
    expect(text).toContain(sentence);
  }
});

async function renderWith(params: Record<string, string | undefined>) {
  const { prelude } = await prerender(
    <WithMessages>
      <AuditLogsPage searchParams={Promise.resolve(params)} />
    </WithMessages>,
  );
  return new Response(prelude).text();
}
it('次のページにもユーザー名と操作の種類と期間を残す', async () => {
  const filter = { action: 'user.disabled', handle: 'bob', from: '2026-12-02', to: '2026-12-25' };
  const html = await renderWith(filter);
  const path = html
    .replaceAll('&amp;', '&')
    .match(/href="(\/admin\/audit-logs\?[^"]*cursor=more[^"]*)"/)?.[1];
  expect(path).toBeDefined();
  expect(Object.fromEntries(new URL(path ?? '', 'https://example.com').searchParams)).toEqual({
    ...filter,
    cursor: 'more',
  });
});
it.each([
  { from: '2026-12-25', to: '2026-12-02' },
  { handle: 'x'.repeat(257) },
  { action: 'unknown' },
])('正しくない条件 %o では権限だけを確かめて一覧を出さない', async (params) => {
  const text = await renderWith(params);
  expect(list).toHaveBeenLastCalledWith({ limit: 1 });
  expect(text).toContain('ユーザー名、操作の種類と期間を確認してください。');
  expect(text).not.toContain('ボブを無効に変更');
});

it('操作が正しくなくても、正しいユーザー名と期間を入力欄に残す', async () => {
  const text = await renderWith({
    action: 'unknown',
    handle: 'bob',
    from: '2026-12-01',
    to: '2026-12-25',
  });
  for (const value of ['bob', '2026-12-01', '2026-12-25'])
    expect(text).toContain(`value="${value}"`);
});
