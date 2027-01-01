import {
  ATTACHMENT_USAGE_UPLOADERS_MAX,
  type adminUser,
  type auditLog,
  dateTimeInput,
  type eventDeliveries,
  type mailSettingsInput,
  type managedLoginSettings,
  type managedMailSettings,
  type managedSemanticSearchSettings,
  type managedSsoSettings,
  type semanticIndex,
  type ssoSettingsInput,
  type webhook,
} from '@knowledge/contract';
import {
  type AdminUserSummary,
  type AuditLogRecord,
  addWebhook,
  approveUser,
  attachmentUsage,
  changeUserRole,
  checkEmbedding,
  checkSso,
  deleteWebhook,
  eventDeliveryStatus,
  eventTarget,
  getAnnouncementSettings,
  getLoginSettings,
  getMailSettings,
  getSemanticSearchSettings,
  getSiteGuide,
  getSiteSettings,
  getSsoSettings,
  getUsageRecordSettings,
  isAdmin,
  type LoginSettingsView,
  listAuditLogs,
  listMailTemplates,
  listUsers,
  listWebhooks,
  type MailSettingsView,
  type NoteOwner,
  type OutboxStatus,
  previewMailTemplate,
  previewUserTransfer,
  readNoteAsAdmin,
  rejectUser,
  retryEventDelivery,
  retryNoteEmbedding,
  retryWebhook,
  revokeUserAccess,
  rotateWebhookSecret,
  type SemanticIndexReport,
  type SemanticSearchSettingsView,
  type SiteGuideView,
  type SsoSettingsView,
  semanticIndexStatus,
  sendTestMail,
  setUserDisabled,
  startHereTitle,
  transferUserNotes,
  type User,
  updateAnnouncement,
  updateLoginSettings,
  updateMailSettings,
  updateMailTemplate,
  updateSemanticSearchSettings,
  updateSiteGuide,
  updateSiteSettings,
  updateSsoSettings,
  updateUsageRecordSettings,
  type Viewer,
  type Webhook,
} from '@knowledge/core';
import { z } from 'zod';
import { signedIn } from './authenticate.js';
import { type AppDeps, currentSemanticSearch, os } from './context.js';
import { cursorCodec } from './cursor.js';
import { readerStateOf, toNoteOutput } from './notes.js';
import { ssoRedirectUri } from './sso.js';

/** ユーザーの一覧の nextCursor の中身（最後の人のユーザー名と、承認待ちか） */
const userCursor = cursorCodec(z.object({ handle: z.string(), pending: z.boolean() }));
/** 監査ログの nextCursor の中身（最後の 1 件の日時と ID） */
const auditCursor = cursorCodec(z.object({ at: dateTimeInput, id: z.guid() }));

const toUserRef = (user: NoteOwner) => ({
  id: user.id,
  handle: user.handle,
  displayName: user.displayName,
  disabled: user.disabled,
});

/** 管理者が変えたあとのユーザー */
const toChangedUserOutput = (user: NoteOwner & Pick<User, 'email' | 'role' | 'pending'>) => ({
  ...toUserRef(user),
  email: user.email,
  role: user.role,
  pending: user.pending,
});

const toAdminUserOutput = (user: AdminUserSummary): z.input<typeof adminUser> => ({
  ...toChangedUserOutput(user),
  lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
});

const toAuditLogOutput = (log: AuditLogRecord): z.input<typeof auditLog> => ({
  id: log.id,
  action: log.action,
  actor: log.actor && toUserRef(log.actor),
  targetId: log.targetId,
  targetUser: log.targetUser && toUserRef(log.targetUser),
  detail: log.detail,
  at: log.at.toISOString(),
});

const toEventDeliveriesOutput = (status: OutboxStatus): z.input<typeof eventDeliveries> => ({
  pending: status.pending,
  retrying: status.retrying,
  quarantined: status.quarantined,
  oldestPendingAt: status.oldestPendingAt?.toISOString() ?? null,
  failed: status.failed.map(({ id, event, attempts, reason, nextAttemptAt }) => ({
    id,
    type: event.type,
    target: eventTarget(event),
    attempts,
    reason,
    nextAttemptAt: nextAttemptAt?.toISOString() ?? null,
  })),
});

const toSemanticIndexOutput = (report: SemanticIndexReport): z.input<typeof semanticIndex> =>
  report.configured
    ? {
        ...report,
        oldestPendingAt: report.oldestPendingAt?.toISOString() ?? null,
        failed: report.failed.map(({ nextAttemptAt, ...failed }) => ({
          ...failed,
          nextAttemptAt: nextAttemptAt?.toISOString() ?? null,
        })),
      }
    : report;

const toLoginSettingsOutput = (view: LoginSettingsView): z.input<typeof managedLoginSettings> => ({
  ...view.settings,
  managedByEnv: view.managedByEnv,
});

const toMailSettingsOutput = ({
  settings,
  ...view
}: MailSettingsView): z.input<typeof managedMailSettings> => ({ ...settings, ...view });

const toSsoSettingsOutput = (
  { settings, ...view }: SsoSettingsView,
  { webOrigin }: AppDeps,
): z.input<typeof managedSsoSettings> => ({
  ...settings,
  ...view,
  redirectUri: ssoRedirectUri(webOrigin),
});

const toSemanticSearchSettingsOutput = ({
  settings,
  managedByEnv,
}: SemanticSearchSettingsView): z.input<typeof managedSemanticSearchSettings> => ({
  ...settings,
  managedByEnv,
});

const toMailDraft = ({ password, ...settings }: z.output<typeof mailSettingsInput>) => ({
  settings,
  password,
});

const toSsoDraft = ({ clientSecret, ...settings }: z.output<typeof ssoSettingsInput>) => ({
  settings,
  clientSecret,
});

const toWebhookOutput = (hook: Webhook): z.input<typeof webhook> => ({
  ...hook,
  createdAt: hook.createdAt.toISOString(),
  lastDeliveredAt: hook.lastDeliveredAt?.toISOString() ?? null,
  nextAttemptAt: hook.nextAttemptAt?.toISOString() ?? null,
});

/**
 * 管理の手続き。管理者かどうかは中核が決め、管理者でなければ 403。
 * 一覧は 1 件多く読んで、続きがあるかを決める
 */
export function adminRouter(deps: AppDeps) {
  const withStartTitle = async (viewer: Viewer, guide: SiteGuideView) => ({
    ...guide,
    startHereTitle: await startHereTitle(deps, viewer, guide.startHere),
  });
  return {
    notes: {
      get: os.admin.notes.get.use(signedIn(deps)).handler(async ({ context, input, errors }) => {
        const result = await readNoteAsAdmin(deps, context.viewer, input.id);
        if (result.kind === 'forbidden') throw errors.FORBIDDEN();
        if (result.kind === 'not_found') throw errors.NOT_FOUND();
        const { note } = result;
        const state = await readerStateOf(deps, context.viewer, note);
        return toNoteOutput(note, state, context.viewer, 'both');
      }),
    },
    settings: {
      get: os.admin.settings.get.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const settings = await getSiteSettings(deps, context.viewer);
        if (settings === 'forbidden') throw errors.FORBIDDEN();
        return settings;
      }),
      update: os.admin.settings.update
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const { base, ...next } = input;
          const result = await updateSiteSettings(deps, context.viewer, next, base);
          switch (result.kind) {
            case 'saved':
              return result.settings;
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'changed':
              throw errors.CONFLICT({ data: { current: result.current } });
          }
        }),
    },
    loginSettings: {
      get: os.admin.loginSettings.get.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const view = await getLoginSettings(deps, context.viewer);
        if (view === 'forbidden') throw errors.FORBIDDEN();
        return toLoginSettingsOutput(view);
      }),
      update: os.admin.loginSettings.update
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const { base, ...next } = input;
          const result = await updateLoginSettings(deps, context.viewer, next, base);
          switch (result.kind) {
            case 'saved':
              return toLoginSettingsOutput(result.view);
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'changed':
              throw errors.CONFLICT({ data: { current: toLoginSettingsOutput(result.current) } });
            case 'managed_by_env':
              throw errors.SETTING_MANAGED_BY_ENV();
            case 'own_login_blocked':
              throw errors.OWN_LOGIN_BLOCKED();
          }
        }),
    },
    mailSettings: {
      get: os.admin.mailSettings.get.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const view = await getMailSettings(deps, context.viewer);
        if (view === 'forbidden') throw errors.FORBIDDEN();
        return toMailSettingsOutput(view);
      }),
      update: os.admin.mailSettings.update
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const { base, password, ...next } = input;
          const result = await updateMailSettings(deps, context.viewer, next, password, base);
          switch (result.kind) {
            case 'saved':
              return toMailSettingsOutput(result.view);
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'changed':
              throw errors.CONFLICT({ data: { current: toMailSettingsOutput(result.current) } });
            case 'managed_by_env':
              throw errors.SETTING_MANAGED_BY_ENV();
            case 'password_required':
              throw errors.MAIL_PASSWORD_REQUIRED();
            case 'sso_required':
              throw errors.SSO_REQUIRED();
          }
        }),
      test: os.admin.mailSettings.test
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await sendTestMail(
            deps,
            context.viewer,
            input.settings === undefined ? null : toMailDraft(input.settings),
          );
          switch (result.kind) {
            case 'done':
              return { to: result.to, failure: result.failure };
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'not_configured':
              throw errors.MAIL_NOT_CONFIGURED();
            case 'password_required':
              throw errors.MAIL_PASSWORD_REQUIRED();
          }
        }),
    },
    ssoSettings: {
      get: os.admin.ssoSettings.get.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const view = await getSsoSettings(deps, context.viewer);
        if (view === 'forbidden') throw errors.FORBIDDEN();
        return toSsoSettingsOutput(view, deps);
      }),
      update: os.admin.ssoSettings.update
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const { base, clientSecret, ...next } = input;
          const result = await updateSsoSettings(deps, context.viewer, next, clientSecret, base);
          switch (result.kind) {
            case 'saved':
              return toSsoSettingsOutput(result.view, deps);
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'changed':
              throw errors.CONFLICT({
                data: { current: toSsoSettingsOutput(result.current, deps) },
              });
            case 'managed_by_env':
              throw errors.SETTING_MANAGED_BY_ENV();
            case 'secret_required':
              throw errors.SSO_SECRET_REQUIRED();
            case 'mail_required':
              throw errors.MAIL_REQUIRED();
            case 'own_login_blocked':
              throw errors.OWN_LOGIN_BLOCKED();
          }
        }),
      check: os.admin.ssoSettings.check
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await checkSso(
            deps,
            context.viewer,
            input.settings === undefined ? null : toSsoDraft(input.settings),
          );
          switch (result.kind) {
            case 'done':
              return { failure: result.failure };
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'not_configured':
              throw errors.SSO_NOT_CONFIGURED();
            case 'secret_required':
              throw errors.SSO_SECRET_REQUIRED();
          }
        }),
    },
    semanticSearchSettings: {
      get: os.admin.semanticSearchSettings.get
        .use(signedIn(deps))
        .handler(async ({ context, errors }) => {
          const view = await getSemanticSearchSettings(deps, context.viewer);
          if (view === 'forbidden') throw errors.FORBIDDEN();
          return toSemanticSearchSettingsOutput(view);
        }),
      update: os.admin.semanticSearchSettings.update
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const { base, ...next } = input;
          const result = await updateSemanticSearchSettings(deps, context.viewer, next, base);
          switch (result.kind) {
            case 'saved':
              return toSemanticSearchSettingsOutput(result.view);
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'changed':
              throw errors.CONFLICT({
                data: { current: toSemanticSearchSettingsOutput(result.current) },
              });
            case 'managed_by_env':
              throw errors.SETTING_MANAGED_BY_ENV();
            case 'host_not_allowed':
              throw errors.HOST_NOT_ALLOWED();
          }
        }),
      check: os.admin.semanticSearchSettings.check
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await checkEmbedding(deps, context.viewer, input.settings ?? null);
          switch (result.kind) {
            case 'done':
              return { failure: result.failure };
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'not_configured':
              throw errors.SEMANTIC_SEARCH_NOT_CONFIGURED();
          }
        }),
    },
    announcement: {
      get: os.admin.announcement.get.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const settings = await getAnnouncementSettings(deps, context.viewer);
        if (settings === 'forbidden') throw errors.FORBIDDEN();
        return settings;
      }),
      update: os.admin.announcement.update
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const { base, ...settings } = input;
          const result = await updateAnnouncement(deps, context.viewer, settings, base);
          switch (result.kind) {
            case 'saved':
              return result.settings;
            case 'expired':
              throw errors.EXPIRY_PASSED();
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'changed':
              throw errors.CONFLICT({ data: { current: result.current } });
          }
        }),
    },
    siteGuide: {
      get: os.admin.siteGuide.get.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const guide = await getSiteGuide(deps, context.viewer);
        if (guide === 'forbidden') throw errors.FORBIDDEN();
        return withStartTitle(context.viewer, guide);
      }),
      update: os.admin.siteGuide.update
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const { base, ...next } = input;
          const result = await updateSiteGuide(deps, context.viewer, next, base);
          switch (result.kind) {
            case 'saved':
              return withStartTitle(context.viewer, result.view);
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'changed':
              throw errors.CONFLICT({
                data: { current: await withStartTitle(context.viewer, result.current) },
              });
            case 'too_complex':
              throw errors.BODY_TOO_COMPLEX();
            case 'start_unavailable':
              throw errors.START_HERE_UNAVAILABLE();
          }
        }),
    },
    usageRecords: {
      get: os.admin.usageRecords.get.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const settings = await getUsageRecordSettings(deps, context.viewer);
        if (settings === 'forbidden') throw errors.FORBIDDEN();
        return settings;
      }),
      update: os.admin.usageRecords.update
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const { base, ...next } = input;
          const result = await updateUsageRecordSettings(deps, context.viewer, next, base);
          switch (result.kind) {
            case 'saved':
              return result.settings;
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'changed':
              throw errors.CONFLICT({ data: { current: result.current } });
          }
        }),
    },
    mailTemplates: {
      list: os.admin.mailTemplates.list.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const templates = await listMailTemplates(deps, context.viewer);
        if (templates === 'forbidden') throw errors.FORBIDDEN();
        return { templates };
      }),
      update: os.admin.mailTemplates.update
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const { kind, base, ...next } = input;
          const result = await updateMailTemplate(deps, context.viewer, kind, next, base);
          switch (result.kind) {
            case 'saved':
              return result.view;
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'changed':
              throw errors.CONFLICT({ data: { current: result.current } });
            case 'invalid':
              throw errors.MAIL_TEMPLATE_INVALID({ data: result.problem });
          }
        }),
      preview: os.admin.mailTemplates.preview
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const { kind, ...texts } = input;
          const result = previewMailTemplate(deps, context.viewer, kind, texts);
          switch (result.kind) {
            case 'done':
              return result.mail;
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'invalid':
              throw errors.MAIL_TEMPLATE_INVALID({ data: result.problem });
          }
        }),
    },
    users: {
      list: os.admin.users.list.use(signedIn(deps)).handler(async ({ context, input, errors }) => {
        const after = input.cursor === undefined ? null : userCursor.decode(input.cursor);
        const users = await listUsers(deps, context.viewer, {
          q: input.q ?? '',
          filter: input.filter ?? null,
          after,
          limit: input.limit + 1,
        });
        if (users === 'forbidden') throw errors.FORBIDDEN();
        const page = users.slice(0, input.limit);
        const last = page.at(-1);
        return {
          users: page.map(toAdminUserOutput),
          nextCursor:
            users.length > input.limit && last
              ? userCursor.encode({ handle: last.handle, pending: last.pending })
              : null,
        };
      }),
      update: os.admin.users.update
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await changeUserRole(deps, context.viewer, input.id, input.role);
          switch (result.kind) {
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'not_found':
              throw errors.USER_NOT_FOUND();
            case 'own_role':
              throw errors.OWN_ROLE();
            case 'changed':
              return toChangedUserOutput(result.user);
          }
        }),
      approve: os.admin.users.approve
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await approveUser(deps, context.viewer, input.id);
          switch (result.kind) {
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'not_found':
              throw errors.USER_NOT_FOUND();
            case 'disabled':
              throw errors.USER_DISABLED();
            case 'approved':
              return toChangedUserOutput(result.user);
          }
        }),
      reject: os.admin.users.reject
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await rejectUser(deps, context.viewer, input.id);
          switch (result.kind) {
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'not_found':
              throw errors.USER_NOT_FOUND();
            case 'already_approved':
              throw errors.USER_ALREADY_APPROVED();
            case 'rejected':
              return toChangedUserOutput(result.user);
          }
        }),
      disable: os.admin.users.disable
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await setUserDisabled(deps, context.viewer, input.id, true);
          switch (result.kind) {
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'not_found':
              throw errors.USER_NOT_FOUND();
            case 'own_account':
              throw errors.OWN_ACCOUNT();
            case 'changed':
              return toChangedUserOutput(result.user);
          }
        }),
      enable: os.admin.users.enable
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await setUserDisabled(deps, context.viewer, input.id, false);
          if (result.kind === 'forbidden') throw errors.FORBIDDEN();
          if (result.kind !== 'changed') throw errors.USER_NOT_FOUND();
          return toChangedUserOutput(result.user);
        }),
      revokeAccess: os.admin.users.revokeAccess
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await revokeUserAccess(deps, context.viewer, input.id);
          switch (result.kind) {
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'not_found':
              throw errors.USER_NOT_FOUND();
            case 'revoked':
              return toChangedUserOutput(result.user);
          }
        }),
      transferPreview: os.admin.users.transferPreview
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await previewUserTransfer(deps, context.viewer, input.id);
          if (result === 'forbidden') throw errors.FORBIDDEN();
          if (result === 'not_found') throw errors.USER_NOT_FOUND();
          if (result === 'not_disabled') throw errors.USER_NOT_DISABLED();
          return result;
        }),
      transferNotes: os.admin.users.transferNotes
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await transferUserNotes(
            deps,
            context.viewer,
            input.id,
            input.to,
            input.expected,
          );
          switch (result.kind) {
            case 'book_access_denied':
              throw errors.BOOK_TRANSFER_DENIED();
            case 'changed':
              throw errors.TRANSFER_CHANGED();
            case 'forbidden':
              throw errors.FORBIDDEN();
            case 'not_found':
              throw errors.USER_NOT_FOUND();
            case 'not_disabled':
              throw errors.USER_NOT_DISABLED();
            case 'recipient_not_found':
              throw errors.NEW_OWNER_NOT_FOUND();
            case 'transferred':
              return { count: result.count, books: input.expected?.books };
          }
        }),
    },
    attachments: {
      usage: os.admin.attachments.usage.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const usage = await attachmentUsage(deps, context.viewer, ATTACHMENT_USAGE_UPLOADERS_MAX);
        if (usage === 'forbidden') throw errors.FORBIDDEN();
        return usage;
      }),
    },
    version: os.admin.version.use(signedIn(deps)).handler(({ context, errors }) => {
      if (!isAdmin(context.viewer)) throw errors.FORBIDDEN();
      return { version: deps.version };
    }),
    deliveries: {
      get: os.admin.deliveries.get.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const status = await eventDeliveryStatus(deps, context.viewer);
        if (status === 'forbidden') throw errors.FORBIDDEN();
        return toEventDeliveriesOutput(status);
      }),
      retry: os.admin.deliveries.retry
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await retryEventDelivery(deps, context.viewer, input.id);
          if (result === 'forbidden') throw errors.FORBIDDEN();
          if (result === 'not_found') throw errors.EVENT_NOT_FOUND();
        }),
    },
    semanticIndex: {
      get: os.admin.semanticIndex.get.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const report = await semanticIndexStatus(
          { semanticSearch: await currentSemanticSearch(deps) },
          context.viewer,
        );
        if (report === 'forbidden') throw errors.FORBIDDEN();
        return toSemanticIndexOutput(report);
      }),
      retry: os.admin.semanticIndex.retry
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await retryNoteEmbedding(
            { semanticSearch: await currentSemanticSearch(deps) },
            context.viewer,
            input.id,
          );
          if (result === 'forbidden') throw errors.FORBIDDEN();
        }),
    },
    webhooks: {
      list: os.admin.webhooks.list.use(signedIn(deps)).handler(async ({ context, errors }) => {
        const webhooks = await listWebhooks(deps, context.viewer);
        if (webhooks === 'forbidden') throw errors.FORBIDDEN();
        return { webhooks: webhooks.map(toWebhookOutput) };
      }),
      create: os.admin.webhooks.create
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const added = await addWebhook(deps, context.viewer, input.url);
          if (added === 'forbidden') throw errors.FORBIDDEN();
          if (added === 'host_not_allowed') throw errors.HOST_NOT_ALLOWED();
          return { webhook: toWebhookOutput(added.webhook), secret: added.secret };
        }),
      delete: os.admin.webhooks.delete
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await deleteWebhook(deps, context.viewer, input.id);
          if (result === 'forbidden') throw errors.FORBIDDEN();
        }),
      retry: os.admin.webhooks.retry
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const result = await retryWebhook(deps, context.viewer, input.id);
          if (result === 'forbidden') throw errors.FORBIDDEN();
          if (result === 'not_found') throw errors.WEBHOOK_NOT_FOUND();
        }),
      rotateSecret: os.admin.webhooks.rotateSecret
        .use(signedIn(deps))
        .handler(async ({ context, input, errors }) => {
          const rotated = await rotateWebhookSecret(deps, context.viewer, input.id);
          if (rotated === 'forbidden') throw errors.FORBIDDEN();
          if (rotated === 'not_found') throw errors.WEBHOOK_NOT_FOUND();
          return {
            webhook: toWebhookOutput(rotated.webhook),
            secret: rotated.secret,
            previousUntil: rotated.previousUntil?.toISOString() ?? null,
          };
        }),
    },
    auditLogs: os.admin.auditLogs
      .use(signedIn(deps))
      .handler(async ({ context, input, errors }) => {
        const before =
          input.cursor === undefined
            ? null
            : (({ at, id }) => ({ at: new Date(at), id }))(auditCursor.decode(input.cursor));
        const logs = await listAuditLogs(deps, context.viewer, before, input.limit + 1, {
          action: input.action,
          handle: input.handle?.replace(/^@/, '').toLowerCase(),
          from: input.from === undefined ? undefined : new Date(`${input.from}T00:00:00+09:00`),
          until: input.to === undefined ? undefined : new Date(`${input.to}T15:00:00Z`),
        });
        if (logs === 'forbidden') throw errors.FORBIDDEN();
        const page = logs.slice(0, input.limit);
        const last = page.at(-1);
        return {
          logs: page.map(toAuditLogOutput),
          nextCursor:
            logs.length > input.limit && last
              ? auditCursor.encode({ at: last.at.toISOString(), id: last.id })
              : null,
        };
      }),
  };
}
