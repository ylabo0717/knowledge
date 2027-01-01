import { dateTimeInput, type notification, type shownNotifications } from '@knowledge/contract';
import {
  countUnseenNotifications,
  listNotifications,
  type NotificationItem,
  readNotifications,
  type ShownNotifications,
  seeNotifications,
} from '@knowledge/core';
import { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { cursorCodec } from './cursor.js';

/** 通知の一覧の nextCursor の中身 */
const notificationCursor = cursorCodec(z.object({ at: dateTimeInput, id: z.guid() }));

function toNotificationOutput({ at, ...item }: NotificationItem): z.input<typeof notification> {
  return { ...item, at: at.toISOString() };
}

const shown = (input: z.output<typeof shownNotifications>): ShownNotifications => ({
  throughId: input.through,
  followedSeq: input.followedThrough,
});

/** 自分への通知（/notifications） */
export function notificationsRouter(deps: AppDeps) {
  return {
    list: os.notifications.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input }) => {
        const after =
          input.cursor === undefined ? undefined : notificationCursor.decode(input.cursor);
        const page = await listNotifications(deps, context.viewer, {
          after: after && { at: new Date(after.at), id: after.id },
          limit: input.limit,
          unread: input.unread === 'true',
          comments: input.comments === 'true',
        });
        return {
          items: page.items.map(toNotificationOutput),
          nextCursor:
            page.next &&
            notificationCursor.encode({ at: page.next.at.toISOString(), id: page.next.id }),
          followed: page.followed && {
            count: page.followed.count,
            at: page.followed.at.toISOString(),
            through: page.followed.seq,
            tags: page.followed.tags.map(({ name, count }) => ({ name, count })),
            authors: page.followed.authors,
          },
        };
      }),
    count: os.notifications.count
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context }) => {
        return countUnseenNotifications(deps, context.viewer);
      }),
    seen: os.notifications.seen
      .use(signedIn(deps))
      .use(requireScope)
      .handler(({ context, input }) => seeNotifications(deps, context.viewer, shown(input))),
    read: os.notifications.read
      .use(signedIn(deps))
      .use(requireScope)
      .handler(({ context, input }) =>
        readNotifications(
          deps,
          context.viewer,
          'notificationId' in input || 'noteId' in input || 'commentIds' in input
            ? input
            : shown(input),
        ),
      ),
  };
}
