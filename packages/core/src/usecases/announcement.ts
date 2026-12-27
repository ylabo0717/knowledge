import type { Viewer } from '../domain/note.js';
import type { Announcement, Clock, IdGenerator, SettingGroupRepository } from '../ports/index.js';
import { isAdmin } from './admin.js';

interface AnnouncementDeps {
  settingGroups: SettingGroupRepository;
}

/** いま全員に出しているお知らせ。出していなければ null */
export async function currentAnnouncement(deps: AnnouncementDeps): Promise<Announcement | null> {
  const stored = await deps.settingGroups.get('announcement');
  return stored === null || stored.message === '' ? null : stored;
}

/** 管理画面で見るお知らせの文。出していなければ空 */
export async function getAnnouncementMessage(
  deps: AnnouncementDeps,
  viewer: Viewer,
): Promise<string | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return (await currentAnnouncement(deps))?.message ?? '';
}

/** changed: base を見たあとにほかの管理者が変えていて、何も変えなかった。current はいまの文 */
export type AnnouncementUpdateResult =
  { kind: 'saved'; message: string } | { kind: 'changed'; current: string } | { kind: 'forbidden' };

/**
 * お知らせの文を next に変える。空ならお知らせをやめる。base は変える人が見ていた文で、ログインの設定と同じく、いまの文と照合する。
 * 変えるたびに新しい id を付け、前のお知らせを閉じた人にも出し直す
 */
export async function updateAnnouncement(
  deps: AnnouncementDeps & { clock: Clock; ids: IdGenerator },
  viewer: Viewer,
  next: string,
  base: string,
): Promise<AnnouncementUpdateResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const stored = await deps.settingGroups.get('announcement');
  const current = stored?.message ?? '';
  // もう送った内容になっていれば、もとが違っても成功にする（応答だけが届かなかった保存の送り直し）
  if (current === next) return { kind: 'saved', message: next };
  if (current !== base) return { kind: 'changed', current };
  const updated = await deps.settingGroups.update(
    'announcement',
    { id: deps.ids.newId(), message: next },
    stored,
    {
      actorId: viewer.userId,
      action: 'settings.announcement_changed',
      targetId: null,
      detail: JSON.stringify({ message: next, previous: current }),
      at: deps.clock.now(),
    },
  );
  if (updated) return { kind: 'saved', message: next };
  // 読んでから書くまでの間に、ほかの管理者が変えた。いまの文ともう一度照合する
  return updateAnnouncement(deps, viewer, next, base);
}
