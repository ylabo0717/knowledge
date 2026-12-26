import { currentAnnouncement } from '@knowledge/core';
import { requireSession, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';

/** 全員へのお知らせ */
export const announcementRouter = (deps: AppDeps) =>
  os.announcement
    .use(signedIn(deps))
    .use(requireSession)
    .handler(async () => ({ announcement: await currentAnnouncement(deps) }));
