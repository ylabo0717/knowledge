import { describe, expect, it } from 'vitest';
import type { SessionViewer, TokenViewer } from '../domain/note.js';
import type { ApiToken, ApiTokenSummary } from '../domain/token.js';
import type { ApiTokenRepository } from '../ports/index.js';
import {
  authenticateToken,
  authenticateUploadSecret,
  issueToken,
  issueUploadSecret,
  listTokens,
  revokeToken,
} from './tokens.js';

const now = new Date('2026-11-26T10:00:00+09:00');
const clock = { now: () => now };

const token = (over: Partial<ApiToken> = {}): ApiToken => ({
  id: 't-1',
  user: { id: 'u-1', disabled: false, role: 'member' },
  scopes: ['notes:read'],
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  ...over,
});

/** 秘密の値 'secret' に、渡したトークンが保存されている状態。markUsed で記録した時刻を used に残す */
const depsWith = (stored: ApiToken | null) => {
  const used: [string, Date][] = [];
  return {
    tokens: {
      findBySecret: async (secret: string) => (secret === 'secret' ? stored : null),
      markUsed: async (tokenId: string, at: Date) => {
        used.push([tokenId, at]);
      },
    },
    clock,
    used,
  };
};

describe('authenticateToken', () => {
  it('有効なトークンなら、持ち主のトークン経由の Viewer（トークンの ID とスコープ付き）を返す', async () => {
    const t = token({ scopes: ['notes:write'] });
    expect(await authenticateToken(depsWith(t), 'secret')).toEqual({
      kind: 'token',
      userId: 'u-1',
      tokenId: 't-1',
      scopes: ['notes:write'],
    });
  });

  it('usage:read は、持ち主がいまも管理者のときだけ残す。ほかのスコープは変えない', async () => {
    const scopesOf = async (role: 'admin' | 'member') => {
      const user = { id: 'u-1', disabled: false, role };
      const t = token({ user, scopes: ['notes:read', 'usage:read'] });
      return authenticateToken(depsWith(t), 'secret');
    };
    expect(await scopesOf('admin')).toMatchObject({ scopes: ['notes:read', 'usage:read'] });
    expect(await scopesOf('member')).toMatchObject({ scopes: ['notes:read'] });
  });

  it('見つからないトークンは null', async () => {
    expect(await authenticateToken(depsWith(token()), 'other')).toBeNull();
    expect(await authenticateToken(depsWith(null), 'secret')).toBeNull();
  });

  it('失効したトークンは null', async () => {
    const t = token({ revokedAt: new Date('2026-11-01T00:00:00+09:00') });
    expect(await authenticateToken(depsWith(t), 'secret')).toBeNull();
  });

  it('有効期限ちょうどから使えない。その直前までは使える', async () => {
    const at = (ms: number) => token({ expiresAt: new Date(now.getTime() + ms) });
    expect(await authenticateToken(depsWith(at(0)), 'secret')).toBeNull();
    expect(await authenticateToken(depsWith(at(-1)), 'secret')).toBeNull();
    expect(await authenticateToken(depsWith(at(1)), 'secret')).not.toBeNull();
  });

  it('持ち主のアカウントが無効なら null', async () => {
    const t = token({ user: { id: 'u-1', disabled: true, role: 'member' } });
    expect(await authenticateToken(depsWith(t), 'secret')).toBeNull();
  });

  it('使えたら、まだ使っていないトークンの最終利用をいまにする', async () => {
    const deps = depsWith(token());
    await authenticateToken(deps, 'secret');
    expect(deps.used).toEqual([['t-1', now]]);
  });

  it('前の記録から 1 分たっていれば最終利用を書き直し、たっていなければ書かない', async () => {
    const recent = depsWith(token({ lastUsedAt: new Date(now.getTime() - 59_999) }));
    await authenticateToken(recent, 'secret');
    expect(recent.used).toEqual([]);
    const stale = depsWith(token({ lastUsedAt: new Date(now.getTime() - 60_000) }));
    await authenticateToken(stale, 'secret');
    expect(stale.used).toEqual([['t-1', now]]);
  });

  it('使えないトークンの最終利用は書かない', async () => {
    const deps = depsWith(token({ revokedAt: new Date('2026-11-01T00:00:00+09:00') }));
    await authenticateToken(deps, 'secret');
    expect(deps.used).toEqual([]);
  });
});

const alice: SessionViewer = { kind: 'session', userId: 'u-alice', role: 'member' };

/** 保存の口の偽物。create に渡したものを created に残し、決まった ID と秘密の値を返す */
const repository = (over: Partial<ApiTokenRepository> = {}) => {
  const created: Parameters<ApiTokenRepository['create']>[0][] = [];
  const tokens: ApiTokenRepository = {
    findBySecret: async () => null,
    create: async (t) => {
      created.push(t);
      return { id: 't-new', secret: 'new-secret' };
    },
    listActive: async () => [],
    listRevoked: async () => [],
    findName: async () => null,
    revoke: async () => false,
    markUsed: async () => {},
    createUploadSecret: async () => 'upload-secret',
    findByUploadSecret: async () => null,
    createDownloadSecret: async () => 'download-secret',
    findByDownloadSecret: async () => null,
    deleteExpiredUrlSecrets: async () => 0,
    ...over,
  };
  return { tokens, clock, created };
};

describe('issueUploadSecret', () => {
  const viewer: TokenViewer = {
    kind: 'token',
    userId: 'u-alice',
    tokenId: 't-1',
    scopes: ['notes:write'],
  };
  const minutesLater = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

  it('期限は 10 分後。発行に使ったトークンの期限が先に来るなら、その時刻にする', async () => {
    const expiryWith = async (tokenExpiresAt: Date | null) => {
      const saved: Date[] = [];
      const summary = { name: 'x', scopes: [], createdAt: now, lastUsedAt: null };
      const deps = repository({
        listActive: async () => [
          { ...summary, id: 't-other', expiresAt: minutesLater(1) },
          { ...summary, id: 't-1', expiresAt: tokenExpiresAt },
        ],
        createUploadSecret: async (_, expiresAt) => {
          saved.push(expiresAt);
          return 'upload-secret';
        },
      });
      const { expiresAt } = await issueUploadSecret(deps, viewer);
      expect(saved).toEqual([expiresAt]);
      return expiresAt;
    };
    expect(await expiryWith(null)).toEqual(minutesLater(10));
    expect(await expiryWith(minutesLater(11))).toEqual(minutesLater(10));
    expect(await expiryWith(minutesLater(2))).toEqual(minutesLater(2));
  });
});

describe('issueToken', () => {
  it('持ち主・名前・スコープ・いまの時刻で保存し、秘密の値と持ち主に見せるトークンを返す', async () => {
    const deps = repository();
    const issued = await issueToken(deps, alice, 'session', {
      name: 'Claude Code',
      scopes: ['notes:write'],
      expiresInDays: 30,
    });
    const expiresAt = new Date('2026-12-26T10:00:00+09:00');
    expect(deps.created).toEqual([
      {
        userId: 'u-alice',
        name: 'Claude Code',
        scopes: ['notes:write'],
        createdAt: now,
        expiresAt,
      },
    ]);
    expect(issued).toEqual({
      secret: 'new-secret',
      token: {
        id: 't-new',
        name: 'Claude Code',
        scopes: ['notes:write'],
        createdAt: now,
        lastUsedAt: null,
        expiresAt,
      },
    });
  });

  it('期限の日数が null なら期限なし', async () => {
    const deps = repository();
    const issued = await issueToken(deps, alice, 'session', {
      name: 'x',
      scopes: ['notes:read'],
      expiresInDays: null,
    });
    expect(deps.created[0]?.expiresAt).toBeNull();
    expect(issued).toMatchObject({ token: { expiresAt: null } });
  });

  it('同じスコープが重なっていれば 1 つにまとめる', async () => {
    const deps = repository();
    const issued = await issueToken(deps, alice, 'session', {
      name: 'x',
      scopes: ['notes:read', 'notes:write', 'notes:read'],
      expiresInDays: 365,
    });
    expect(deps.created[0]?.scopes).toEqual(['notes:read', 'notes:write']);
    expect(issued).toMatchObject({ token: { scopes: ['notes:read', 'notes:write'] } });
  });

  it('利用の統計を読むスコープは、管理者にだけ発行する', async () => {
    const request = {
      name: '分析',
      scopes: ['notes:read' as const, 'usage:read' as const],
      expiresInDays: 90,
    };
    const deps = repository();
    expect(await issueToken(deps, alice, 'session', request)).toBe('forbidden');
    expect(deps.created).toEqual([]);
    expect(await issueToken(deps, { ...alice, role: 'admin' }, 'session', request)).toMatchObject({
      token: { scopes: ['notes:read', 'usage:read'] },
    });
  });
});

describe('失効したセッション', () => {
  it('確かめたあとにセッションが失効していたら、発行しない', async () => {
    const sessions: string[] = [];
    const deps = repository({
      create: async (_, session) => {
        sessions.push(session);
        return null;
      },
    });
    const request = { name: 'x', scopes: ['notes:read' as const], expiresInDays: null };
    expect(await issueToken(deps, alice, 'session', request)).toBe('signed_out');
    expect(sessions).toEqual(['session']);
  });
});

describe('listTokens', () => {
  it('本人の失効していないトークンを、保存の口が返した順に返す', async () => {
    const listed: ApiTokenSummary[] = [
      {
        id: 't-2',
        name: 'b',
        scopes: ['notes:read'],
        createdAt: now,
        lastUsedAt: null,
        expiresAt: null,
      },
    ];
    const asked: string[] = [];
    const deps = repository({
      listActive: async (userId) => {
        asked.push(userId);
        return listed;
      },
    });
    expect((await listTokens(deps, alice)).active).toEqual(listed);
    expect(asked).toEqual(['u-alice']);
  });
});

describe('revokeToken', () => {
  it('本人のトークンをいまの時刻で失効させる', async () => {
    const revoked: [string, string, Date][] = [];
    const deps = repository({
      revoke: async (userId, tokenId, at) => {
        revoked.push([userId, tokenId, at]);
        return true;
      },
    });
    expect(await revokeToken(deps, alice, 't-1')).toBe('revoked');
    expect(revoked).toEqual([['u-alice', 't-1', now]]);
  });

  it('本人のトークンが見つからなければ not_found', async () => {
    expect(await revokeToken(repository(), alice, 't-1')).toBe('not_found');
  });
});

describe('authenticateUploadSecret', () => {
  const authenticate = (stored: ApiToken | null) =>
    authenticateUploadSecret(
      { tokens: repository({ findByUploadSecret: async () => stored }).tokens, clock },
      'upload-secret',
    );

  it('発行に使ったトークンがいまも下書きを書けるときだけ、その持ち主として通す', async () => {
    const writer = token({ scopes: ['notes:write'] });
    const drafter = token({ scopes: ['notes:draft'] });
    expect(await authenticate(writer)).toMatchObject({ kind: 'token', userId: writer.user.id });
    expect(await authenticate(drafter)).toMatchObject({ kind: 'token', userId: drafter.user.id });
    expect(await authenticate(null)).toBeNull();
    expect(await authenticate({ ...writer, scopes: ['notes:read'] })).toBeNull();
    expect(await authenticate({ ...writer, revokedAt: now })).toBeNull();
    expect(await authenticate({ ...writer, expiresAt: now })).toBeNull();
    expect(await authenticate({ ...writer, user: { ...writer.user, disabled: true } })).toBeNull();
  });
});
