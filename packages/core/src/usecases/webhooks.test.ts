import { describe, expect, it } from 'vitest';
import type { AuditEntry } from '../domain/audit.js';
import type { Viewer } from '../domain/note.js';
import type { Webhook } from '../domain/webhook.js';
import type { WebhookRepository } from '../ports/index.js';
import {
  addWebhook,
  deleteWebhook,
  listWebhooks,
  retryWebhook,
  rotateWebhookSecret,
} from './webhooks.js';

const now = new Date('2026-12-23T10:00:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'u-admin', role: 'admin' };
const member: Viewer = { kind: 'session', userId: 'u-member', role: 'member' };
const adminToken: Viewer = {
  kind: 'token',
  userId: 'u-admin',
  tokenId: 't-1',
  scopes: ['notes:write'],
};

const URL = 'https://search.example.com/hooks?key=s3cret';
const REFUSED = 'https://other.example.com/hook';

function setup() {
  const rows = new Map<string, Webhook>();
  const audits: AuditEntry[] = [];
  const retried: { id: string; now: Date }[] = [];
  const rotated: { now: Date; previousUntil: Date }[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('使わない');
  };
  const webhooks: WebhookRepository = {
    list: async () => [...rows.values()],
    create: async ({ id, url, createdAt }, audit) => {
      const webhook: Webhook = {
        id,
        url,
        createdAt,
        lastDeliveredAt: null,
        attempts: 0,
        lastError: null,
        nextAttemptAt: null,
      };
      rows.set(id, webhook);
      audits.push(audit);
      return { webhook, secret: 'whsec_test' };
    },
    delete: async (id, audit) => {
      const row = rows.get(id);
      if (row === undefined) return;
      rows.delete(id);
      audits.push(audit(row.url));
    },
    retry: async (id, at) => {
      retried.push({ id, now: at });
      return rows.has(id);
    },
    rotateSecret: async (id, times, audit) => {
      const webhook = rows.get(id);
      if (webhook === undefined) return null;
      rotated.push(times);
      audits.push(audit(webhook.url));
      return { webhook, secret: 'whsec_next', previousUntil: times.previousUntil };
    },
    claimDue: unused,
    recordDelivered: unused,
    recordFailed: unused,
  };
  let count = 0;
  const deps = {
    webhooks,
    outbound: { allows: (url: string) => url !== REFUSED },
    ids: { newId: () => `w-${++count}` },
    clock: { now: () => now },
  };
  return { deps, audits, retried, rotated };
}

describe('Webhook の管理', () => {
  it('運用者が送信を許していないホストは足せず、監査ログにも残さない', async () => {
    const { deps, audits } = setup();
    expect(await addWebhook(deps, admin, REFUSED)).toBe('host_not_allowed');
    expect(await listWebhooks(deps, admin)).toEqual([]);
    expect(audits).toEqual([]);
  });

  it('管理者は送り先を足せ、秘密の値を受け取る。監査ログには送り先のオリジンだけを残す', async () => {
    const { deps, audits } = setup();
    const added = await addWebhook(deps, admin, URL);
    expect(added).toMatchObject({
      webhook: { id: 'w-1', url: URL, createdAt: now },
      secret: 'whsec_test',
    });
    expect(await listWebhooks(deps, admin)).toMatchObject([{ id: 'w-1', url: URL }]);
    expect(audits).toEqual([
      {
        actorId: 'u-admin',
        action: 'webhook.created',
        targetId: 'w-1',
        detail: 'https://search.example.com',
        at: now,
      },
    ]);
  });

  it('管理者は送り先を消せる。監査ログには送り先のオリジンだけを残し、もうなくても失敗しない', async () => {
    const { deps, audits } = setup();
    await addWebhook(deps, admin, URL);
    expect(await deleteWebhook(deps, admin, 'w-1')).toBe('deleted');
    expect(await deleteWebhook(deps, admin, 'w-1')).toBe('deleted');
    expect(await listWebhooks(deps, admin)).toEqual([]);
    expect(audits.slice(1)).toEqual([
      {
        actorId: 'u-admin',
        action: 'webhook.deleted',
        targetId: 'w-1',
        detail: 'https://search.example.com',
        at: now,
      },
    ]);
  });

  it('管理者は、失敗した送り先へすぐ送り直させられる。ない送り先は not_found', async () => {
    const { deps, retried } = setup();
    await addWebhook(deps, admin, URL);
    expect(await retryWebhook(deps, admin, 'w-1')).toBe('accepted');
    expect(retried).toEqual([{ id: 'w-1', now }]);
    expect(await retryWebhook(deps, admin, 'w-9')).toBe('not_found');
  });

  it('管理者は秘密の値を交換でき、前の値も 24 時間は使える。監査ログに残す。ない送り先は not_found', async () => {
    const { deps, audits, rotated } = setup();
    await addWebhook(deps, admin, URL);
    expect(await rotateWebhookSecret(deps, admin, 'w-1')).toMatchObject({
      webhook: { id: 'w-1' },
      secret: 'whsec_next',
    });
    expect(rotated).toEqual([{ now, previousUntil: new Date('2026-12-24T10:00:00+09:00') }]);
    expect(audits.slice(1)).toEqual([
      {
        actorId: 'u-admin',
        action: 'webhook.secret_rotated',
        targetId: 'w-1',
        detail: 'https://search.example.com',
        at: now,
      },
    ]);
    expect(await rotateWebhookSecret(deps, admin, 'w-9')).toBe('not_found');
  });

  it.each([
    ['一般の人のセッション', member],
    ['管理者のトークン', adminToken],
  ])('%s には、読ませず何も変えさせない', async (_, viewer) => {
    const { deps, audits, retried } = setup();
    await addWebhook(deps, admin, URL);
    expect(await listWebhooks(deps, viewer)).toBe('forbidden');
    expect(await addWebhook(deps, viewer, URL)).toBe('forbidden');
    expect(await deleteWebhook(deps, viewer, 'w-1')).toBe('forbidden');
    expect(await retryWebhook(deps, viewer, 'w-1')).toBe('forbidden');
    expect(await rotateWebhookSecret(deps, viewer, 'w-1')).toBe('forbidden');
    expect(await listWebhooks(deps, admin)).toHaveLength(1);
    expect(audits).toHaveLength(1);
    expect(retried).toEqual([]);
  });
});
