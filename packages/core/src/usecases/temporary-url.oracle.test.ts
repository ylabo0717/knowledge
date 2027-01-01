import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { TokenViewer } from '../domain/note.js';
import type { ApiToken, TokenScope } from '../domain/token.js';
import {
  authenticateDownloadSecret,
  authenticateUploadSecret,
  issueDownloadSecret,
  issueUploadSecret,
} from './tokens.js';

const issuedAt = new Date('2026-12-31T00:00:00Z');
const after = (minutes: number) => new Date(issuedAt.getTime() + minutes * 60_000);
const path = '/files/f-1/a.pdf';

const viewerOf = (scope: TokenScope): TokenViewer => ({
  kind: 'token',
  userId: 'u-1',
  tokenId: 't-1',
  scopes: [scope],
});

const histories: {
  kind: 'アップロード' | 'ダウンロード';
  /** 使うときのトークンの権限 */
  scope: TokenScope;
  /** トークンの期限（発行からの分）。null は期限なし */
  tokenMinutes: number | null;
  /** 発行してから使うまでの分 */
  usedAt: number;
  revoked: boolean;
  disabled: boolean;
}[] = [];
for (const kind of ['アップロード', 'ダウンロード'] as const) {
  for (const scope of [
    'notes:read',
    'notes:suggest',
    'notes:draft',
    'notes:write',
    'usage:read',
  ] as const) {
    for (const tokenMinutes of [null, 5, 10, 15]) {
      for (const usedAt of [0, 4, 5, 9, 10, 15]) {
        for (const revoked of [false, true]) {
          for (const disabled of [false, true]) {
            histories.push({ kind, scope, tokenMinutes, usedAt, revoked, disabled });
          }
        }
      }
    }
  }
}

oracleProperty({
  id: 'temporary-url',
  owns: [
    'src/usecases/tokens.ts#usableUntil',
    'src/usecases/tokens.ts#temporaryUrlViewer',
    'src/usecases/tokens.ts#issueUploadSecret',
    'src/usecases/tokens.ts#issueDownloadSecret',
    'src/usecases/tokens.ts#authenticateUploadSecret',
    'src/usecases/tokens.ts#authenticateDownloadSecret',
  ],
  law: {
    statement:
      '一時 URL は、発行から 10 分と、発行に使ったトークンの期限の早い方まで、そのトークンがいまも使えて要る権限（送るなら notes:draft、受け取るなら notes:read）を持つときだけ、そのトークンの持ち主として使える。受け取れるのは、発行したときのパスだけ。',
    authority: 'POST /attachments/upload-urls と POST /download-urls の説明（packages/contract）',
    limits:
      'アップロード用とダウンロード用の値が互いの代わりにならないことは保存先の共通テスト、読めるファイルの範囲は API のテストで確かめる。',
  },
  histories,
  label: ({ kind, scope, tokenMinutes, usedAt, revoked, disabled }) =>
    `${kind}・${scope}・トークン${tokenMinutes ?? '期限なし'}・${usedAt} 分後・失効${revoked}・無効${disabled}`,
  model: ({ kind, scope, tokenMinutes, usedAt, revoked, disabled }) => {
    const lifetime = Math.min(10, tokenMinutes ?? 10);
    const allowed =
      kind === 'アップロード'
        ? ['notes:draft', 'notes:write']
        : ['notes:read', 'notes:suggest', 'notes:draft', 'notes:write'];
    const usable = usedAt < lifetime && !revoked && !disabled && allowed.includes(scope);
    return {
      expiresAt: after(lifetime).toISOString(),
      found: !usable
        ? null
        : kind === 'アップロード'
          ? viewerOf(scope)
          : { viewer: viewerOf(scope), path },
    };
  },
  driver: async ({ kind, scope, tokenMinutes, usedAt, revoked, disabled }, observe) => {
    let current = issuedAt;
    const expiresAt = tokenMinutes === null ? null : after(tokenMinutes);
    const token = {
      id: 't-1',
      user: { id: 'u-1', disabled, role: 'admin' },
      scopes: [scope],
      expiresAt,
      revokedAt: revoked ? issuedAt : null,
      lastUsedAt: null,
    } as ApiToken;
    let saved: { path: string; expiresAt: Date } | null = null;
    const find = (secret: string, now: Date) =>
      secret === 'secret' && saved !== null && now < saved.expiresAt ? saved : null;
    const deps = {
      clock: { now: () => current },
      tokens: {
        listActive: async () => [
          {
            id: 't-0',
            name: '',
            scopes: [],
            createdAt: issuedAt,
            lastUsedAt: null,
            expiresAt: after(1),
          },
          { id: 't-1', name: '', scopes: [], createdAt: issuedAt, lastUsedAt: null, expiresAt },
        ],
        createUploadSecret: async (_: string, until: Date) => {
          saved = { path: '', expiresAt: until };
          return 'secret';
        },
        createDownloadSecret: async (_: string, to: string, until: Date) => {
          saved = { path: to, expiresAt: until };
          return 'secret';
        },
        findByUploadSecret: async (secret: string, now: Date) => find(secret, now) && token,
        findByDownloadSecret: async (secret: string, now: Date) => {
          const found = find(secret, now);
          return found && { token, path: found.path };
        },
      },
    };
    try {
      const upload = kind === 'アップロード';
      const { secret, expiresAt: until } = upload
        ? await issueUploadSecret(deps, viewerOf(scope))
        : await issueDownloadSecret(deps, viewerOf(scope), path);
      current = after(usedAt);
      const found = upload
        ? await authenticateUploadSecret(deps, secret)
        : await authenticateDownloadSecret(deps, secret);
      observe('一時 URL', { expiresAt: until.toISOString(), found });
    } catch (error) {
      observe('一時 URL', { error: String(error) });
    }
  },
  check: (_, trace, expected) =>
    differs('一時 URL', '使える人と時間を限る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '失効したトークンの URL を通す',
      history: {
        enumerated: 'ダウンロード・notes:read・トークン期限なし・0 分後・失効true・無効false',
      },
      law: '使える人と時間を限る',
      corrupt: () => [
        {
          checkpoint: '一時 URL',
          value: {
            expiresAt: after(10).toISOString(),
            found: { viewer: viewerOf('notes:read'), path },
          },
        },
      ],
    },
  ],
});
