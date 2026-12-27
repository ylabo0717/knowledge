import { describe, expect, it } from 'vitest';
import type { Viewer } from '../domain/note.js';
import { currentAnnouncement, getAnnouncementMessage, updateAnnouncement } from './announcement.js';
import { memorySettingGroup } from './memory-setting-group.js';

const now = new Date('2026-12-25T10:00:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'u-1', role: 'admin' };
const member: Viewer = { ...admin, role: 'member' };

function setup() {
  const { settingGroups, state, audits } = memorySettingGroup('announcement', null);
  let id = 0;
  const deps = { settingGroups, ids: { newId: () => `a-${++id}` }, clock: { now: () => now } };
  return { deps, state, audits };
}

describe('お知らせ', () => {
  it('管理者だけが出せて、監査ログに残る。空にするとやめる', async () => {
    const { deps, audits } = setup();
    expect(await currentAnnouncement(deps)).toBeNull();
    expect(await updateAnnouncement(deps, member, '停止します', '')).toEqual({ kind: 'forbidden' });
    expect(await getAnnouncementMessage(deps, member)).toBe('forbidden');
    expect(await updateAnnouncement(deps, admin, '停止します', '')).toEqual({
      kind: 'saved',
      message: '停止します',
    });
    expect(await currentAnnouncement(deps)).toEqual({ id: 'a-1', message: '停止します' });
    expect(await getAnnouncementMessage(deps, admin)).toBe('停止します');
    expect(audits).toEqual([
      {
        actorId: 'u-1',
        action: 'settings.announcement_changed',
        targetId: null,
        detail: '{"message":"停止します","previous":""}',
        at: now,
      },
    ]);
    await updateAnnouncement(deps, admin, '', '停止します');
    expect(await currentAnnouncement(deps)).toBeNull();
    expect(await getAnnouncementMessage(deps, admin)).toBe('');
  });

  it('同じ文でも、やめてから出し直せば新しい id にする（前に閉じた人にも出す）', async () => {
    const { deps } = setup();
    await updateAnnouncement(deps, admin, '停止します', '');
    await updateAnnouncement(deps, admin, '', '停止します');
    await updateAnnouncement(deps, admin, '停止します', '');
    expect(await currentAnnouncement(deps)).toEqual({ id: 'a-3', message: '停止します' });
  });

  it('見ていた文と違えば変えない。もう送った文になっていれば、id も監査ログも変えずに保存済みにする', async () => {
    const { deps, audits } = setup();
    await updateAnnouncement(deps, admin, 'A', '');
    expect(await updateAnnouncement(deps, admin, 'B', '')).toEqual({
      kind: 'changed',
      current: 'A',
    });
    expect(await updateAnnouncement(deps, admin, 'A', '')).toEqual({ kind: 'saved', message: 'A' });
    expect(await currentAnnouncement(deps)).toEqual({ id: 'a-1', message: 'A' });
    expect(audits).toHaveLength(1);
  });

  it('読んでから書くまでの間に同じ文が保存されたら、保存済みにする', async () => {
    const { deps, state, audits } = setup();
    const { update } = deps.settingGroups;
    deps.settingGroups.update = async (...args) => {
      state.stored = { id: 'a-other', message: 'A' };
      return update(...args);
    };
    expect(await updateAnnouncement(deps, admin, 'A', '')).toEqual({ kind: 'saved', message: 'A' });
    expect(audits).toEqual([]);
  });
});
