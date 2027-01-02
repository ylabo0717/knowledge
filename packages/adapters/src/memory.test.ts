import type { DomainEvent } from '@knowledge/core';
import { describeAttachmentRepository } from './attachments/contract.js';
import { MemoryAttachmentRepository } from './attachments/memory.js';
import { describeBookmarkRepository } from './bookmarks/contract.js';
import { MemoryBookmarkRepository } from './bookmarks/memory.js';
import { describeBookRepository } from './books/contract.js';
import { MemoryBookRepository } from './books/memory.js';
import { describeCommentRepository } from './comments/contract.js';
import { MemoryCommentRepository } from './comments/memory.js';
import { describeEmbedder } from './embedding/contract.js';
import { describeFeedRepository } from './feed/contract.js';
import { MemoryFeedRepository } from './feed/memory.js';
import { describeFollowRepository } from './follows/contract.js';
import { MemoryFollowRepository } from './follows/memory.js';
import { describeLikeRepository } from './likes/contract.js';
import { MemoryLikeRepository } from './likes/memory.js';
import { describeLinkCardRepository } from './link-cards/contract.js';
import { MemoryLinkCardRepository } from './link-cards/memory.js';
import { describeLoginAttemptRepository } from './login-attempts/contract.js';
import { MemoryLoginAttemptRepository } from './login-attempts/memory.js';
import { describeLoginCodeRepository } from './login-codes/contract.js';
import { MemoryLoginCodeRepository } from './login-codes/memory.js';
import { describeManualRepository } from './manual/contract.js';
import { MemoryManualRepository } from './manual/memory.js';
import { describeNoteRepository } from './notes/contract.js';
import { MemoryNoteRepository } from './notes/memory.js';
import { describeNotificationRepository } from './notifications/contract.js';
import { MemoryNotificationRepository } from './notifications/memory.js';
import { describeOperationRequestRepository } from './operation-requests/contract.js';
import { MemoryOperationRequestRepository } from './operation-requests/memory.js';
import { describeEventOutbox } from './outbox/contract.js';
import { MemoryEventOutbox } from './outbox/memory.js';
import { describePeerReviewRepository } from './peer-reviews/contract.js';
import { MemoryPeerReviewRepository } from './peer-reviews/memory.js';
import { describeReviewRepository } from './reviews/contract.js';
import { MemoryReviewRepository } from './reviews/memory.js';
import { describeSearchIndex } from './search/contract.js';
import { MemorySearchIndex } from './search/memory.js';
import { describeSemanticIndex } from './search/semantic-contract.js';
import { MemorySemanticIndex } from './search/semantic-memory.js';
import { describeSessionRepository } from './sessions/contract.js';
import { MemorySessionRepository } from './sessions/memory.js';
import { describeSettingGroupRepository } from './setting-groups/contract.js';
import { MemorySettingGroupRepository } from './setting-groups/memory.js';
import { describeStorageCleanupRepository } from './storage-cleanups/contract.js';
import { MemoryStorageCleanupRepository } from './storage-cleanups/memory.js';
import { describeSuggestionRepository } from './suggestions/contract.js';
import { MemorySuggestionRepository } from './suggestions/memory.js';
import { FakeEmbedder } from './testing/fake-embedder.js';
import { describeApiTokenRepository } from './tokens/contract.js';
import { MemoryApiTokenRepository } from './tokens/memory.js';
import { describeUsageEventRepository } from './usage/contract.js';
import { MemoryUsageEventRepository } from './usage/memory.js';
import { describeUsageStatsRepository } from './usage/stats-contract.js';
import { MemoryUsageStatsRepository } from './usage/stats-memory.js';
import { describeUserRepository } from './users/contract.js';
import {
  MemoryAuditLogRepository,
  MemorySiteSettingsRepository,
  MemoryUserRepository,
} from './users/memory.js';
import { describeNoteViewRepository } from './views/contract.js';
import { MemoryNoteViewRepository } from './views/memory.js';
import { describeWebhookRepository } from './webhooks/contract.js';
import { MemoryWebhookRepository } from './webhooks/memory.js';

/** メモリー実装も、PostgreSQL の実装と同じ共通テストを通す */

const handle = () => `user-${crypto.randomUUID()}`;

describeUserRepository('memory', async () => {
  const repository = new MemoryUserRepository();
  return {
    repository,
    auditLogs: new MemoryAuditLogRepository(repository),
    sessions: new MemorySessionRepository(repository),
    tokens: new MemoryApiTokenRepository(repository),
    loginCodes: new MemoryLoginCodeRepository(repository),
    siteSettings: new MemorySiteSettingsRepository(repository),
    cleanups: repository.storageCleanups,
    insertUser: async (user) => repository.insert(user),
  };
});

describeManualRepository('memory', async () => new MemoryManualRepository());

describeSettingGroupRepository('memory', async () => {
  const users = new MemoryUserRepository();
  return {
    repository: new MemorySettingGroupRepository(users),
    auditLogs: new MemoryAuditLogRepository(users),
  };
});

describeSessionRepository('memory', async () => {
  const users = new MemoryUserRepository();
  return {
    repository: new MemorySessionRepository(users),
    insertUser: async (user) => users.insert({ handle: handle(), ...user }),
  };
});

describeApiTokenRepository('memory', async () => {
  const users = new MemoryUserRepository();
  const repository = new MemoryApiTokenRepository(users);
  return {
    repository,
    sessions: new MemorySessionRepository(users),
    auditLogs: new MemoryAuditLogRepository(users),
    insertUser: async (user) => users.insert({ handle: handle(), ...user }),
    insert: async (token) => repository.insert({ ...token, expiresAt: null, revokedAt: null }),
  };
});

describeOperationRequestRepository('memory', async () => {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  return {
    repository: new MemoryOperationRequestRepository(tokens),
    insertToken: async () => {
      const userId = users.insert({ handle: handle() });
      const secret = `secret-${userId}`;
      const token = { userId, secret, scopes: [], expiresAt: null, revokedAt: null, name: 'CI' };
      return { userId, tokenId: tokens.insert(token) };
    },
    revoke: async ({ userId, tokenId }) => {
      await tokens.revoke(userId, tokenId, new Date('2026-12-31T10:00:30+09:00'));
    },
  };
});

describeLoginAttemptRepository('memory', async () => new MemoryLoginAttemptRepository());

describeLoginCodeRepository('memory', async () => new MemoryLoginCodeRepository());

describeEmbedder('fake', async () => new FakeEmbedder());

/** ノートの持ち主にするユーザーを users に足す */
const insertOwner = (users: MemoryUserRepository) => {
  const h = handle();
  const id = users.insert({ handle: h, displayName: 'テスト 太郎' });
  return { id, handle: h, displayName: 'テスト 太郎', disabled: false };
};

describeFollowRepository('memory', async () => {
  const users = new MemoryUserRepository();
  return {
    repository: new MemoryFollowRepository(users),
    addUser: async ({ displayName, disabled = false }) => {
      const h = handle();
      return {
        id: users.insert({ handle: h, displayName, disabled }),
        handle: h,
        displayName,
        disabled,
      };
    },
    rename: async (id, displayName) => {
      await users.updateProfile(id, { displayName });
    },
  };
});

describeNoteRepository('memory', async () => {
  const users = new MemoryUserRepository();
  return {
    repository: new MemoryNoteRepository(users),
    books: new MemoryBookRepository(users),
    comments: new MemoryCommentRepository(users),
    owner: insertOwner(users),
    tokenId: crypto.randomUUID(),
    other: insertOwner(users),
    addUser: async ({ displayName, disabled = false }) => {
      const h = handle();
      return {
        id: users.insert({ handle: h, displayName, disabled }),
        handle: h,
        displayName,
        disabled,
      };
    },
  };
});

describeSuggestionRepository('memory', async () => {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const notes = new MemoryNoteRepository(users);
  return {
    repository: new MemorySuggestionRepository(users, notes, notes.events),
    notes,
    outbox: new MemoryEventOutbox(notes.events),
    insertToken: async (name) => {
      const userId = users.insert({ handle: handle() });
      const secret = `secret-${userId}`;
      const token = { userId, secret, scopes: [], expiresAt: null, revokedAt: null, name };
      return { userId, tokenId: tokens.insert(token) };
    },
    disable: async (id) => {
      const audit = { actorId: null, targetId: id, detail: null, at: new Date('2027-01-01') };
      await users.setDisabled(id, true, { ...audit, action: 'user.disabled' });
    },
  };
});

describePeerReviewRepository('memory', async () => {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const notes = new MemoryNoteRepository(users);
  const suggestions = new MemorySuggestionRepository(users, notes, notes.events);
  return {
    repository: new MemoryPeerReviewRepository(users, notes, suggestions),
    suggestions,
    notes,
    outbox: new MemoryEventOutbox(notes.events),
    insertUser: async () => users.insert({ handle: handle() }),
    disable: async (id) => {
      const audit = { actorId: null, targetId: id, detail: null, at: new Date('2027-01-01') };
      await users.setDisabled(id, true, { ...audit, action: 'user.disabled' });
    },
    insertToken: async (userId) => {
      const secret = `secret-${userId}`;
      return tokens.insert({
        ...{ userId, secret, scopes: [], expiresAt: null, revokedAt: null, name: 'AI' },
      });
    },
  };
});

describeReviewRepository('memory', async () => {
  const users = new MemoryUserRepository();
  const notes = new MemoryNoteRepository(users);
  const suggestions = new MemorySuggestionRepository(users, notes, notes.events);
  return {
    repository: new MemoryReviewRepository(users, notes, suggestions),
    suggestions,
    notes,
    outbox: new MemoryEventOutbox(notes.events),
    insertUser: async () => users.insert({ handle: handle() }),
    disable: async (id) => {
      const audit = { actorId: null, targetId: id, detail: null, at: new Date('2027-01-01') };
      await users.setDisabled(id, true, { ...audit, action: 'user.disabled' });
    },
  };
});

describeSearchIndex('memory', async () => {
  const users = new MemoryUserRepository();
  return {
    index: new MemorySearchIndex(users),
    owner: insertOwner(users),
    other: insertOwner(users),
  };
});

describeSemanticIndex('memory', async () => {
  const users = new MemoryUserRepository();
  const documents = new MemorySearchIndex(users);
  return {
    index: new MemorySemanticIndex(documents),
    documents,
    owner: insertOwner(users),
    other: insertOwner(users),
    dimensions: 8,
  };
});

describeEventOutbox('memory', async () => {
  const log: DomainEvent[] = [];
  let recordedAt = new Date(0);
  const outbox = new MemoryEventOutbox(log, { now: () => recordedAt });
  return {
    outbox,
    // メモリーの実装は 1 つのプロセスの中だけで使うので、同時に配るのも同じインスタンスから
    concurrent: outbox,
    record: async (events, at) => {
      recordedAt = at;
      log.push(...events);
      // 記録した時刻は、アウトボックスが log を次に読んだときに付く
      await outbox.status(0);
    },
  };
});

describeFeedRepository('memory', async () => ({ repository: new MemoryFeedRepository() }));

describeLikeRepository('memory', async () => {
  const repository = new MemoryLikeRepository();
  return { repository, outbox: new MemoryEventOutbox(repository.events) };
});

describeNotificationRepository('memory', async () => ({
  repository: new MemoryNotificationRepository(),
}));

describeBookmarkRepository('memory', async () => ({
  repository: new MemoryBookmarkRepository(),
}));

describeBookRepository('memory', async () => {
  const users = new MemoryUserRepository();
  const notes = new MemoryNoteRepository(users);
  return {
    notes,
    repository: new MemoryBookRepository(users, notes),
    alice: insertOwner(users),
    bob: insertOwner(users),
  };
});

describeCommentRepository('memory', async () => {
  const users = new MemoryUserRepository();
  const h = handle();
  const repository = new MemoryCommentRepository(users);
  return {
    repository,
    outbox: new MemoryEventOutbox(repository.events),
    author: insertOwner(users),
    other: insertOwner(users),
    retired: {
      id: users.insert({ handle: h, displayName: '佐藤 太郎', disabled: true }),
      handle: h,
      displayName: '佐藤 太郎',
      disabled: true,
    },
  };
});

describeUsageEventRepository('memory', async () => {
  const repository = new MemoryUsageEventRepository();
  return { repository, recorded: async () => repository.recorded() };
});

describeNoteViewRepository('memory', async () => {
  const repository = new MemoryNoteViewRepository();
  return { repository, recorded: async () => repository.recorded() };
});

describeAttachmentRepository('memory', async () => {
  const users = new MemoryUserRepository();
  const repository = new MemoryAttachmentRepository([], users.storageCleanups, users);
  return {
    repository,
    uploaderId: crypto.randomUUID(),
    notes: new MemoryNoteRepository(users),
    comments: new MemoryCommentRepository(users),
    settings: new MemorySettingGroupRepository(users),
    addUser: async (user) => users.insert(user),
    outbox: new MemoryEventOutbox(repository.events),
    cleanups: repository.storageCleanups,
  };
});

describeLinkCardRepository('memory', async () => {
  const repository = new MemoryLinkCardRepository();
  return { repository, cleanups: repository.storageCleanups };
});

describeStorageCleanupRepository('memory', async () => {
  const cleanups = new MemoryStorageCleanupRepository();
  return {
    cleanups,
    attachments: new MemoryAttachmentRepository([], cleanups),
    users: new MemoryUserRepository(cleanups),
    linkCards: new MemoryLinkCardRepository(cleanups),
  };
});

describeUsageStatsRepository('memory', async (facts) => new MemoryUsageStatsRepository(facts));

describeWebhookRepository('memory', async () => {
  const users = new MemoryUserRepository();
  return {
    repository: new MemoryWebhookRepository(users),
    auditLogs: new MemoryAuditLogRepository(users),
    adminId: users.insert({ handle: handle(), role: 'admin' }),
  };
});
