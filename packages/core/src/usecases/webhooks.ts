import type { AuditEntry } from '../domain/audit.js';
import type { Viewer } from '../domain/note.js';
import {
  nextWebhookAttemptAt,
  urlOrigin,
  WEBHOOK_SECRET_OVERLAP_MS,
  type Webhook,
  type WebhookFailure,
} from '../domain/webhook.js';
import type {
  Clock,
  DueWebhook,
  IdGenerator,
  NoteRepository,
  OutboundPolicy,
  WebhookRepository,
  WebhookSender,
  WebhookSendResult,
} from '../ports/index.js';
import { isAdmin } from './admin.js';

/** 監査ログの記録。URL のパスとクエリーには合言葉が入ることがあるので、オリジンだけを残す */
const webhookAudit = (
  viewer: Viewer,
  action: 'webhook.created' | 'webhook.secret_rotated' | 'webhook.deleted',
  targetId: string,
  url: string,
  at: Date,
): AuditEntry => ({ actorId: viewer.userId, action, targetId, detail: urlOrigin(url), at });

/** 登録した送り先を、新しい順に返す。管理者だけが使える */
export async function listWebhooks(
  deps: { webhooks: Pick<WebhookRepository, 'list'> },
  viewer: Viewer,
): Promise<Webhook[] | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return deps.webhooks.list();
}

/** 送り先を足す。署名に使う秘密の値を返すのはこのときだけ。運用者が送信を許していないホストなら host_not_allowed */
export async function addWebhook(
  deps: {
    webhooks: Pick<WebhookRepository, 'create'>;
    outbound: OutboundPolicy;
    ids: IdGenerator;
    clock: Clock;
  },
  viewer: Viewer,
  url: string,
): Promise<{ webhook: Webhook; secret: string } | 'forbidden' | 'host_not_allowed'> {
  if (!isAdmin(viewer)) return 'forbidden';
  if (!deps.outbound.allows(url)) return 'host_not_allowed';
  const id = deps.ids.newId();
  const now = deps.clock.now();
  return deps.webhooks.create(
    { id, url, createdBy: viewer.userId, createdAt: now },
    webhookAudit(viewer, 'webhook.created', id, url, now),
  );
}

/** 送り先を消す。もうなくても deleted（同じ結果になる） */
export async function deleteWebhook(
  deps: { webhooks: Pick<WebhookRepository, 'delete'>; clock: Clock },
  viewer: Viewer,
  id: string,
): Promise<'deleted' | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  await deps.webhooks.delete(id, (url) =>
    webhookAudit(viewer, 'webhook.deleted', id, url, deps.clock.now()),
  );
  return 'deleted';
}

/** 署名に使う秘密の値を交換し、新しい値を返す（返すのはこのときだけ）。previousUntil までは、前の値でも署名する。前の値を読めなければ null */
export async function rotateWebhookSecret(
  deps: { webhooks: Pick<WebhookRepository, 'rotateSecret'>; clock: Clock },
  viewer: Viewer,
  id: string,
): Promise<
  { webhook: Webhook; secret: string; previousUntil: Date | null } | 'forbidden' | 'not_found'
> {
  if (!isAdmin(viewer)) return 'forbidden';
  const now = deps.clock.now();
  const previousUntil = new Date(now.getTime() + WEBHOOK_SECRET_OVERLAP_MS);
  const rotated = await deps.webhooks.rotateSecret(id, { now, previousUntil }, (url) =>
    webhookAudit(viewer, 'webhook.secret_rotated', id, url, now),
  );
  return rotated === null ? 'not_found' : rotated;
}

/** 失敗して再送を待っている送り先へ、次の配信ですぐ送る。待っていなければ何もしない */
export async function retryWebhook(
  deps: { webhooks: Pick<WebhookRepository, 'retry'>; clock: Clock },
  viewer: Viewer,
  id: string,
): Promise<'accepted' | 'forbidden' | 'not_found'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return (await deps.webhooks.retry(id, deps.clock.now())) ? 'accepted' : 'not_found';
}

/** 知らせの配信が使う接続口 */
export interface WebhookDeps {
  notes: Pick<NoteRepository, 'latestChangeSeq'>;
  webhooks: Pick<WebhookRepository, 'listDue' | 'recordDelivered' | 'recordFailed'>;
  sender: WebhookSender;
  outbound: OutboundPolicy;
  clock: Clock;
}

/** 届かなかった送信。ログに残すので、URL はオリジンだけ */
export interface FailedWebhook {
  id: string;
  origin: string;
  attempts: number;
  reason: WebhookFailure;
  code: string | null;
  nextAttemptAt: Date;
}

/**
 * まだ知らせていない変更のある送り先へ、変更があったことを送る（ジョブ処理が 1 秒おきに呼ぶ）。
 * 送り先ごとに変更履歴のどこまで知らせたかを持つので、続けて起きた変更は 1 回にまとまり、取りこぼさない。
 * どこまでかは送る前に読む。送っている間に起きた変更は、次の回に知らせる。
 * 送り先は並べて送り、失敗は送り先ごとに記録する。HTTP を待つ間、DB のトランザクションは開かない。
 * 送ったあと、記録する前に止まれば同じ ID の知らせをもう一度送る
 */
export async function deliverWebhooks(
  deps: WebhookDeps,
): Promise<{ delivered: number; failed: FailedWebhook[] }> {
  const latestSeq = await deps.notes.latestChangeSeq();
  const due = await deps.webhooks.listDue(latestSeq, deps.clock.now());
  const results = await Promise.all(due.map((webhook) => deliverTo(deps, webhook, latestSeq)));
  const failed = results.filter((result) => result !== null);
  return { delivered: results.length - failed.length, failed };
}

/** 1 つの送り先へ送る。送ってはいけなければ、送らずに失敗にする */
async function send(
  { sender, outbound, clock }: WebhookDeps,
  { id, url, secrets }: DueWebhook,
  latestSeq: number,
): Promise<WebhookSendResult> {
  // 足したあとで許さなくなったホストにも送らないよう、送るたびに照合する
  if (!outbound.allows(url)) return { kind: 'failed', reason: 'HOST_NOT_ALLOWED', code: null };
  // 署名のない知らせは、受け取る側が本物か確かめられないので送らない
  if (secrets === null) return { kind: 'failed', reason: 'SECRET_UNREADABLE', code: null };
  return sender.send(
    { url, secrets },
    { id: `msg_${id}_${latestSeq}`, type: 'notes.changed', at: clock.now() },
  );
}

/** 1 つの送り先へ送り、結果を記録する。届けば null */
async function deliverTo(
  deps: WebhookDeps,
  webhook: DueWebhook,
  latestSeq: number,
): Promise<FailedWebhook | null> {
  const { webhooks, clock } = deps;
  const { id, url, attempts: before } = webhook;
  const result = await send(deps, webhook, latestSeq);
  const now = clock.now();
  if (result.kind === 'delivered') {
    await webhooks.recordDelivered(id, latestSeq, now);
    return null;
  }
  const { reason, code } = result;
  const attempts = before + 1;
  const nextAttemptAt = nextWebhookAttemptAt(attempts, now);
  await webhooks.recordFailed(id, latestSeq, { attempts, reason, nextAttemptAt });
  return { id, origin: urlOrigin(url), attempts, reason, code, nextAttemptAt };
}
