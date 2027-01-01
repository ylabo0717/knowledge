import type { AuditLogRepository, SettingGroupRepository } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。create の時点で、保存した設定と監査ログはない */
export interface SettingGroupRepositoryFixture {
  repository: SettingGroupRepository;
  /** update が書いた監査ログを読む */
  auditLogs: AuditLogRepository;
}

/** サーバーの設定の保存の接続口に共通のテスト。どの実装も、このテストを通ること */
export function describeSettingGroupRepository(
  name: string,
  create: () => Promise<SettingGroupRepositoryFixture>,
) {
  describe(`SettingGroupRepository: ${name}`, () => {
    it('もとにした値のままのときだけ替え、同じトランザクションで監査ログに残す', async () => {
      const { repository, auditLogs } = await create();
      const audit = {
        actorId: null,
        action: 'settings.login_changed' as const,
        targetId: null,
        at: new Date('2026-12-25T10:00:00+09:00'),
      };
      const first = { emailDomains: ['example.com'], requireApproval: false, emailGuide: '' };
      expect(await repository.get('login')).toBeNull();
      expect(await repository.update('login', first, first, { ...audit, detail: 'x' })).toBe(false);
      expect(await repository.get('login')).toBeNull();
      expect(await repository.update('login', first, null, { ...audit, detail: 'a' })).toBe(true);
      expect(await repository.get('login')).toEqual(first);

      const second = {
        emailDomains: ['b.example', 'a.example'],
        requireApproval: true,
        emailGuide: '使えるアドレス\n@b.example',
      };
      expect(await repository.update('login', second, first, { ...audit, detail: 'b' })).toBe(true);
      for (const stale of [
        null,
        first,
        { ...second, requireApproval: false },
        { ...second, emailDomains: ['a.example', 'b.example'] },
      ]) {
        expect(await repository.update('login', first, stale, { ...audit, detail: 'x' })).toBe(
          false,
        );
      }
      expect(await repository.get('login')).toEqual(second);
      const logs = await auditLogs.list(null, 100);
      expect(logs.map((log) => [log.action, log.targetId, log.detail]).sort()).toEqual([
        ['settings.login_changed', null, 'a'],
        ['settings.login_changed', null, 'b'],
      ]);
    });
  });
}
