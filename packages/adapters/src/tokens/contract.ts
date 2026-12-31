import type {
  ApiTokenRepository,
  AuditLogRepository,
  SessionRepository,
  TokenScope,
  UserRole,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { newSession } from '../testing/new-session.js';

/** 共通テストに渡すもの */
export interface ApiTokenRepositoryFixture {
  repository: ApiTokenRepository;
  /** トークンを作るときに要る、画面のセッション */
  sessions: SessionRepository;
  /** 発行と失効で書いた監査ログを読む */
  auditLogs: AuditLogRepository;
  /** トークンの持ち主になるユーザーを書き、ID を返す */
  insertUser(user: { disabled: boolean; role?: UserRole }): Promise<string>;
  /**
   * 秘密の値とスコープの文字列をそのまま保存したトークンを書き、ID を返す。create は知っているスコープしか
   * 受け取らないので、いまは知らないスコープが保存されている行を用意するのに使う
   */
  insert(token: { userId: string; secret: string; scopes: string[] }): Promise<string>;
}

/**
 * API トークンの保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 */
export function describeApiTokenRepository(
  name: string,
  create: () => Promise<ApiTokenRepositoryFixture>,
) {
  describe(`ApiTokenRepository: ${name}`, () => {
    const createdAt = new Date('2026-11-28T10:00:00.123+09:00');
    const expiresAt = new Date('2027-02-26T10:00:00.456+09:00');
    const uploadExpiresAt = new Date('2026-11-28T10:10:00.789+09:00');
    const at = (iso: string) => new Date(`${iso}+09:00`);

    /** userId のトークンを作る。指定しなかった項目は既定の値 */
    const issue = async (
      f: ApiTokenRepositoryFixture,
      userId: string,
      over: Partial<{
        name: string;
        scopes: TokenScope[];
        createdAt: Date;
        expiresAt: Date | null;
      }> = {},
    ) => {
      const token = {
        userId,
        name: 'Claude Code',
        scopes: ['notes:read' as const],
        createdAt,
        expiresAt,
        ...over,
      };
      const created = await f.repository.create(token, await signIn(f, userId));
      if (created === null) throw new Error('セッションがあるのに作れない');
      return created;
    };

    const signIn = (f: ApiTokenRepositoryFixture, userId: string) =>
      newSession(f.sessions, { userId, createdAt, expiresAt });

    it('本人のセッションが残っていなければ、作らない', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const other = await f.insertUser({ disabled: false });
      const deleted = await signIn(f, userId);
      await f.sessions.deleteBySecret(deleted);
      const token = { userId, name: 'x', scopes: [], createdAt, expiresAt };
      for (const session of [deleted, await signIn(f, other), '']) {
        expect(await f.repository.create(token, session)).toBeNull();
      }
      expect(await f.repository.listActive(userId)).toEqual([]);
    });

    it('作ったトークンを、返した秘密の値で読み出せる', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const { id, secret } = await issue(f, userId, { scopes: ['notes:read', 'notes:write'] });
      expect(await f.repository.findBySecret(secret)).toEqual({
        id,
        user: { id: userId, disabled: false, role: 'member' },
        scopes: ['notes:read', 'notes:write'],
        expiresAt,
        revokedAt: null,
        lastUsedAt: null,
      });
    });

    it('秘密の値は作るたびに違い、推測しにくい長さがある', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const created = await Promise.all([1, 2, 3].map(() => issue(f, userId)));
      expect(new Set(created.map((c) => c.secret)).size).toBe(3);
      expect(new Set(created.map((c) => c.id)).size).toBe(3);
      for (const { secret } of created) expect(secret.length).toBeGreaterThanOrEqual(43);
    });

    it('トークンが複数あっても、秘密の値に対応するものを返す', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const first = await issue(f, userId);
      const second = await issue(f, userId, { scopes: ['notes:write'] });
      expect((await f.repository.findBySecret(first.secret))?.id).toBe(first.id);
      expect((await f.repository.findBySecret(second.secret))?.id).toBe(second.id);
    });

    it('秘密の値が 1 文字でも違えば見つからない', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const { secret } = await issue(f, userId);
      for (const other of [secret.slice(1), `${secret}a`, secret.toUpperCase(), '']) {
        if (other !== secret) expect(await f.repository.findBySecret(other)).toBeNull();
      }
    });

    it('失効・期限切れ・持ち主が無効のトークンも、保存されているとおりに返す（使えるかは中核が決める）', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: true, role: 'admin' });
      const past = at('2026-11-01T00:00:00.789');
      const { id, secret } = await issue(f, userId, { expiresAt: past });
      const revokedAt = at('2026-11-28T11:00:00.321');
      expect(await f.repository.revoke(userId, id, revokedAt)).toBe(true);
      expect(await f.repository.findBySecret(secret)).toEqual({
        id,
        user: { id: userId, disabled: true, role: 'admin' },
        scopes: ['notes:read'],
        expiresAt: past,
        revokedAt,
        lastUsedAt: null,
      });
    });

    it('知らないスコープの文字列は、秘密の値で読むときも一覧でも落とす', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const secret = `secret-${crypto.randomUUID()}`;
      await f.insert({ userId, secret, scopes: ['admin', 'notes:write', 'notes:delete'] });
      expect((await f.repository.findBySecret(secret))?.scopes).toEqual(['notes:write']);
      expect((await f.repository.listActive(userId)).map((t) => t.scopes)).toEqual([
        ['notes:write'],
      ]);
    });

    it('一覧は、持ち主の失効していないトークンを、作った日時の新しい順（同じなら ID の大きい順）に返す。期限では絞らない', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const other = await f.insertUser({ disabled: false });
      const oldest = await issue(f, userId, {
        name: '期限切れ',
        createdAt: at('2026-11-01T09:00:00.001'),
        expiresAt: at('2026-11-02T09:00:00.002'),
      });
      const tied = await Promise.all(
        [1, 2].map(() => issue(f, userId, { name: '同じ時刻', createdAt })),
      );
      const newest = await issue(f, userId, {
        name: '書き込み可',
        scopes: ['notes:write'],
        createdAt: at('2026-11-28T12:00:00.003'),
        expiresAt: null,
      });
      const revoked = await issue(f, userId, { createdAt: at('2026-11-28T13:00:00.004') });
      await f.repository.revoke(userId, revoked.id, at('2026-11-28T13:30:00'));
      await issue(f, other, { name: 'ほかの人' });

      expect(await f.repository.listActive(userId)).toEqual([
        {
          id: newest.id,
          name: '書き込み可',
          scopes: ['notes:write'],
          createdAt: at('2026-11-28T12:00:00.003'),
          lastUsedAt: null,
          expiresAt: null,
        },
        ...tied
          .map((t) => t.id)
          .sort()
          .reverse()
          .map((id) => ({
            id,
            name: '同じ時刻',
            scopes: ['notes:read'],
            createdAt,
            lastUsedAt: null,
            expiresAt,
          })),
        {
          id: oldest.id,
          name: '期限切れ',
          scopes: ['notes:read'],
          createdAt: at('2026-11-01T09:00:00.001'),
          lastUsedAt: null,
          expiresAt: at('2026-11-02T09:00:00.002'),
        },
      ]);
    });

    it('トークンのない人の一覧は空', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      expect(await f.repository.listActive(userId)).toEqual([]);
    });

    it('失効させたトークンは一覧から消え、ほかのトークンは残る', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const gone = await issue(f, userId);
      const kept = await issue(f, userId);
      expect(await f.repository.revoke(userId, gone.id, at('2026-11-28T11:00:00'))).toBe(true);
      expect((await f.repository.listActive(userId)).map((t) => t.id)).toEqual([kept.id]);
      expect((await f.repository.findBySecret(kept.secret))?.revokedAt).toBeNull();
    });

    it('発行したときと、初めて失効させたときだけ、だれのどのトークンかを監査ログに残す。秘密の値は残さない', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const { id, secret } = await issue(f, userId, { name: '検索用' });
      const revokedAt = at('2026-11-28T11:00:00');
      await f.repository.revoke(await f.insertUser({ disabled: false }), id, revokedAt);
      await f.repository.revoke(userId, id, revokedAt);
      await f.repository.revoke(userId, id, at('2026-11-28T12:00:00'));
      const logs = (await f.auditLogs.list(null, 100)).filter((log) => log.targetId === id);
      expect(logs).toMatchObject([
        { action: 'token.revoked', actor: { id: userId }, detail: '検索用', at: revokedAt },
        { action: 'token.issued', actor: { id: userId }, detail: '検索用', at: createdAt },
      ]);
      expect(JSON.stringify(logs)).not.toContain(secret);
    });

    it('listRevoked は、持ち主の since 以降に失効させたトークンを、失効した日時の新しい順に返す', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const other = await f.insertUser({ disabled: false });
      const since = at('2026-11-28T11:00:00.100');
      const revoke = async (owner: string, name: string, revokedAt: Date) => {
        const { id } = await issue(f, owner, { name });
        await f.repository.revoke(owner, id, revokedAt);
        return id;
      };
      await revoke(userId, '前に失効', new Date(since.getTime() - 1));
      const first = await revoke(userId, '境目', since);
      const second = await revoke(userId, 'あと', new Date(since.getTime() + 1));
      await revoke(other, 'ほかの人', since);
      await issue(f, userId, { name: '使えるまま' });

      const summary = { scopes: ['notes:read'], createdAt, lastUsedAt: null, expiresAt };
      expect(await f.repository.listRevoked(userId, since)).toEqual([
        { id: second, name: 'あと', ...summary, revokedAt: new Date(since.getTime() + 1) },
        { id: first, name: '境目', ...summary, revokedAt: since },
      ]);
    });

    it('findName は、持ち主のトークンの名前を失効したあとも返す。ほかの人・ない・形の正しくない ID では null', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const other = await f.insertUser({ disabled: false });
      const { id } = await issue(f, userId, { name: '連携' });
      expect(await f.repository.findName(userId, id)).toBe('連携');
      await f.repository.revoke(userId, id, at('2026-11-28T11:00:00'));
      expect(await f.repository.findName(userId, id)).toBe('連携');
      expect(await f.repository.findName(other, id)).toBeNull();
      expect(await f.repository.findName(userId, crypto.randomUUID())).toBeNull();
      expect(await f.repository.findName(userId, 'not-a-uuid')).toBeNull();
    });

    it('失効したトークンをまた失効させても true で、最初に失効した日時のまま', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const { id, secret } = await issue(f, userId);
      const first = at('2026-11-28T11:00:00.111');
      await f.repository.revoke(userId, id, first);
      expect(await f.repository.revoke(userId, id, at('2026-11-28T12:00:00.222'))).toBe(true);
      expect((await f.repository.findBySecret(secret))?.revokedAt).toEqual(first);
    });

    it('ID は大文字で書いても同じトークンを指す（uuid の比べ方は大文字小文字を区別しない）', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const { id, secret } = await issue(f, userId);
      const revokedAt = at('2026-11-28T11:00:00');
      expect(await f.repository.revoke(userId, id.toUpperCase(), revokedAt)).toBe(true);
      expect((await f.repository.findBySecret(secret))?.revokedAt).toEqual(revokedAt);
    });

    it('ほかの人のトークン・ないトークン・形の正しくない ID は失効させず、false を返す', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const other = await f.insertUser({ disabled: false });
      const theirs = await issue(f, other);
      const revokedAt = at('2026-11-28T11:00:00');
      for (const tokenId of [theirs.id, crypto.randomUUID(), 'not-a-uuid', '']) {
        expect(await f.repository.revoke(userId, tokenId, revokedAt)).toBe(false);
      }
      expect((await f.repository.findBySecret(theirs.secret))?.revokedAt).toBeNull();
      expect((await f.repository.listActive(other)).map((t) => t.id)).toEqual([theirs.id]);
    });

    it('使った時刻を記録すると、秘密の値で読むときも一覧でも最終利用として返し、次の記録で書き換える', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const used = await issue(f, userId);
      const unused = await issue(f, userId);
      const first = at('2026-11-28T11:00:00.555');
      await f.repository.markUsed(used.id, first);
      expect((await f.repository.findBySecret(used.secret))?.lastUsedAt).toEqual(first);
      const second = at('2026-11-28T11:05:00.666');
      await f.repository.markUsed(used.id, second);
      expect((await f.repository.findBySecret(used.secret))?.lastUsedAt).toEqual(second);
      expect(
        Object.fromEntries(
          (await f.repository.listActive(userId)).map((t) => [t.id, t.lastUsedAt]),
        ),
      ).toEqual({ [used.id]: second, [unused.id]: null });
    });

    it('アップロード用の秘密の値で、発行に使ったトークンを読み出せる。値は発行するたびに違い、推測しにくい長さがある', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const token = await issue(f, userId, { scopes: ['notes:write'] });
      const other = await issue(f, userId, { scopes: ['notes:write'] });
      const first = await f.repository.createUploadSecret(token.id, uploadExpiresAt);
      const second = await f.repository.createUploadSecret(token.id, uploadExpiresAt);
      expect(second).not.toBe(first);
      expect(first.length).toBeGreaterThanOrEqual(43);
      const found = await f.repository.findByUploadSecret(first, createdAt);
      expect(found).toEqual(await f.repository.findBySecret(token.secret));
      expect((await f.repository.findByUploadSecret(second, createdAt))?.id).toBe(token.id);
      expect(found?.id).not.toBe(other.id);
    });

    it('アップロード用の秘密の値は、期限（expiresAt ちょうど）から見つからない', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const { id } = await issue(f, userId);
      const secret = await f.repository.createUploadSecret(id, uploadExpiresAt);
      const justBefore = new Date(uploadExpiresAt.getTime() - 1);
      expect((await f.repository.findByUploadSecret(secret, justBefore))?.id).toBe(id);
      expect(await f.repository.findByUploadSecret(secret, uploadExpiresAt)).toBeNull();
    });

    it('アップロード用の秘密の値とトークンの秘密の値は、互いの代わりにならない', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const { id, secret } = await issue(f, userId);
      const upload = await f.repository.createUploadSecret(id, uploadExpiresAt);
      expect(await f.repository.findBySecret(upload)).toBeNull();
      expect(await f.repository.findByUploadSecret(secret, createdAt)).toBeNull();
      expect(await f.repository.findByUploadSecret('no-such-secret', createdAt)).toBeNull();
    });

    it('ダウンロード用の秘密の値で、トークンとパスを読み出せる。期限ちょうどから見つからず、アップロード用・トークンの値と互いの代わりにならない', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const { id, secret } = await issue(f, userId);
      const path = '/files/f-1/a.pdf?variant=cover';
      const download = await f.repository.createDownloadSecret(id, path, uploadExpiresAt);
      const upload = await f.repository.createUploadSecret(id, uploadExpiresAt);
      expect(await f.repository.findByDownloadSecret(download, createdAt)).toEqual({
        token: await f.repository.findBySecret(secret),
        path,
      });
      expect(await f.repository.findByDownloadSecret(download, uploadExpiresAt)).toBeNull();
      expect(await f.repository.findByUploadSecret(download, createdAt)).toBeNull();
      expect(await f.repository.findBySecret(download)).toBeNull();
      for (const other of [upload, secret, 'no-such-secret']) {
        expect(await f.repository.findByDownloadSecret(other, createdAt)).toBeNull();
      }
      await f.repository.deleteExpiredUrlSecrets(uploadExpiresAt);
      expect(await f.repository.findByDownloadSecret(download, createdAt)).toBeNull();
    });

    it('期限が now 以前の一時 URL の秘密の値だけを消し、消した数を返す', async () => {
      const f = await create();
      const userId = await f.insertUser({ disabled: false });
      const { id } = await issue(f, userId);
      const expired = await f.repository.createUploadSecret(id, createdAt);
      const alive = await f.repository.createUploadSecret(id, uploadExpiresAt);
      expect(await f.repository.deleteExpiredUrlSecrets(createdAt)).toBeGreaterThanOrEqual(1);
      expect(await f.repository.findByUploadSecret(expired, new Date(0))).toBeNull();
      expect((await f.repository.findByUploadSecret(alive, createdAt))?.id).toBe(id);
    });
  });
}
