import type { Viewer } from '../domain/note.js';
import type { Announcement, Clock, IdGenerator, SettingGroupRepository } from '../ports/index.js';
import { isAdmin } from './admin.js';

interface AnnouncementDeps {
  settingGroups: SettingGroupRepository;
  clock: Clock;
}

type Settings = Omit<Announcement, 'id'>;

function settings(stored: Settings | null): Settings {
  if (!stored?.message) return { message: '' };
  const { message, expiresAt } = stored;
  return expiresAt ? { message, expiresAt: new Date(expiresAt).toISOString() } : { message };
}

function expired(value: Settings, now: Date): boolean {
  return value.expiresAt !== undefined && Date.parse(value.expiresAt) <= now.getTime();
}

/** 期限を過ぎたら、取り下げの処理を待たずに非表示にする */
export async function currentAnnouncement(deps: AnnouncementDeps): Promise<Announcement | null> {
  const stored = await deps.settingGroups.get('announcement');
  return !stored?.message || expired(stored, deps.clock.now()) ? null : stored;
}

/** 再掲載やほかの管理者の変更との照合のため、期限後も設定を返す */
export async function getAnnouncementSettings(
  deps: AnnouncementDeps,
  viewer: Viewer,
): Promise<Settings | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return settings(await deps.settingGroups.get('announcement'));
}

export type AnnouncementUpdateResult =
  | { kind: 'saved'; settings: Settings }
  | { kind: 'changed'; current: Settings }
  | { kind: 'expired' }
  | { kind: 'forbidden' };

const same = (a: Settings, b: Settings) => a.message === b.message && a.expiresAt === b.expiresAt;

/** 変更前の文と期限の両方を照合し、空の文なら期限も消す */
export async function updateAnnouncement(
  deps: AnnouncementDeps & { ids: IdGenerator },
  viewer: Viewer,
  input: Settings,
  base: Settings,
): Promise<AnnouncementUpdateResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const stored = await deps.settingGroups.get('announcement');
  const current = settings(stored);
  const next = settings(input);
  // 応答だけ届かなかった保存は、再送までに期限を過ぎても成功とする
  if (same(current, next)) return { kind: 'saved', settings: next };
  if (!same(current, settings(base))) return { kind: 'changed', current };
  const at = deps.clock.now();
  if (expired(next, at)) return { kind: 'expired' };
  // 掲載中に期限だけ変えたときは閉じたままにし、期限後に再掲載するときは全員に出し直す
  const id =
    stored && current.message === next.message && !expired(current, at)
      ? stored.id
      : deps.ids.newId();
  const updated = await deps.settingGroups.update('announcement', { id, ...next }, stored, {
    actorId: viewer.userId,
    action: 'settings.announcement_changed',
    targetId: null,
    detail: JSON.stringify({
      ...next,
      previous: current.message,
      previousExpiresAt: current.expiresAt,
    }),
    at,
  });
  if (updated) return { kind: 'saved', settings: next };
  return updateAnnouncement(deps, viewer, next, base);
}
