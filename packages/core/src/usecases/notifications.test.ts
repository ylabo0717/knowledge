import { describe, expect, it } from 'vitest';
import type { StoredComment } from '../domain/comment.js';
import type { LinkedNote, Note, NoteDraft, NoteOwner } from '../domain/note.js';
import { isInAppKind } from '../domain/notification.js';
import { type TagKey, tagKeyText, tagOf } from '../domain/tag.js';
import type {
  CommentRepository,
  Follows,
  Mail,
  Mailer,
  NoteMention,
  NoteRepository,
  NotificationOutcome,
  NotificationRepository,
  PendingNotification,
  User,
  UserRepository,
} from '../ports/index.js';
import { MAIL_RUN_LIMIT_MS } from './mail-run.js';
import { memorySettingGroup } from './memory-setting-group.js';
import {
  LIKE_MAIL_WAIT_MS,
  NOTIFICATION_GIVE_UP_MS,
  notifyCoEditors,
  notifyComment,
  notifyCommentLike,
  notifyEditedComment,
  notifyFirstShared,
  notifyFromNote,
  notifyLike,
  notifyLinks,
  notifyMentions,
  notifyReaders,
  purgePublishedNotifications,
  type SendNotificationsResult,
  sendNotifications,
} from './notifications.js';

const start = new Date('2026-12-15T09:00:00+09:00');

/** 送った結果。書かない数は 0 */
const result = (over: Partial<SendNotificationsResult> = {}): SendNotificationsResult => ({
  sent: 0,
  dropped: 0,
  expired: 0,
  failed: [],
  ...over,
});

const user = (id: string, over: Partial<User> = {}): User => ({
  id,
  handle: id,
  displayName: id,
  email: `${id}@mail.example.com`,
  role: 'member',
  disabled: false,
  pending: false,
  editorMode: null,
  locale: null,
  notificationMails: {
    published: 'all',
    comment: true,
    reply: true,
    mention: true,
    shared: true,
    invited: true,
    like: true,
    link: true,
    weekly: true,
  },
  avatarId: null,
  profileConfirmed: true,
  siteGuideSeen: true,
  introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
  pickedNoteIds: [],
  ...over,
});

const note = (id: string, ownerId: string, over: Partial<Note> = {}): Note => ({
  id,
  owner: { id: ownerId, handle: ownerId, displayName: ownerId, disabled: false },
  published: true,
  title: 'デプロイの手順',
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  visibility: 'public',
  readerIds: [],
  coEditorIds: [],
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: start,
  updatedAt: start,
  firstPublishedAt: start,
  body: '本文',
  renderedHtml: '<p>本文</p>',
  headings: [],
  revision: 1,
  deletedAt: null,
  acceptsComments: true,
  successorId: null,
  ...over,
});

const comment = (
  id: string,
  authorId: string,
  over: Partial<StoredComment> = {},
): StoredComment => ({
  id,
  noteId: 'n-1',
  parentId: null,
  author: { id: authorId, handle: authorId, displayName: authorId, disabled: false },
  authorType: 'human',
  body: '3 番目は古いです',
  html: '<p>3 番目は古いです</p>',
  mentionedUserIds: [],
  quote: null,
  createdAt: start,
  version: 0,
  editedAt: null,
  deletedAt: null,
  ...over,
});

const person = (id: string): NoteOwner => ({ id, handle: id, displayName: id, disabled: false });

/** 通知の記録の偽物。鍵が同じなら 2 つ目は作らない */
function memoryNotifications() {
  const unused = async (): Promise<never> => {
    throw new Error('この操作では使わない');
  };
  const rows: (PendingNotification & {
    key: string;
    outcome: NotificationOutcome | null;
    postponedAt: Date | null;
  })[] = [];
  const repository: NotificationRepository = {
    add: async (added) => {
      for (const { key, at, kind, ...n } of added) {
        // 画面だけで知らせる種類は、送る順番に入らない
        if (isInAppKind(kind) || rows.some((r) => r.key === key)) continue;
        rows.push({
          ...n,
          kind,
          key,
          createdAt: at,
          read: false,
          outcome: null,
          postponedAt: null,
        });
      }
    },
    // 送れなかったことのないものを作った順に先に、送れなかったものを最後に送れなかった順にあとに
    listNotifiedLinks: async (noteId) =>
      rows
        .filter((r) => r.noteId === noteId && r.outcome !== 'dropped')
        .flatMap((r) => r.linkedNoteIds ?? []),
    listNotified: async (noteId, kinds, recipientIds) =>
      rows
        .filter((r) => r.noteId === noteId && r.commentId === null)
        .filter((r) => kinds.some((kind) => kind === r.kind) && r.outcome !== 'dropped')
        .filter((r) => recipientIds.includes(r.recipientId)),
    listPending: async (limit, likesUntil) =>
      rows
        .filter((r) => r.outcome === null)
        .filter((r) => r.kind !== 'like' || !likesUntil || r.createdAt <= likesUntil)
        .toSorted(
          (a, b) =>
            (a.postponedAt?.getTime() ?? -1) - (b.postponedAt?.getTime() ?? -1) ||
            Number(a.kind === 'published') - Number(b.kind === 'published') ||
            a.createdAt.getTime() - b.createdAt.getTime(),
        )
        .slice(0, limit)
        .map(({ key: _key, outcome: _outcome, postponedAt: _postponedAt, ...r }) => r),
    findPending: async (id) =>
      (await repository.listPending(rows.length)).find((r) => r.id === id) ?? null,
    listPendingLikes: async (target) =>
      rows
        .filter((r) => r.kind === 'like' && r.outcome === null && !r.read)
        .filter((r) => r.recipientId === target.recipientId && r.noteId === target.noteId)
        .filter((r) => r.commentId === target.commentId)
        .map((r) => r.id),
    postpone: async (ids, at) => {
      for (const row of rows) if (ids.includes(row.id)) row.postponedAt = at;
    },
    expirePending: async (before) => {
      const old = rows.filter((r) => r.outcome === null && r.createdAt < before);
      for (const row of old) row.outcome = 'expired';
      return old.length;
    },
    finish: async (ids, outcome) => {
      const pending = rows.filter((r) => ids.includes(r.id) && r.outcome === null);
      for (const row of pending) row.outcome = outcome;
    },
    deletePublished: unused,
    list: unused,
    markSeen: unused,
    markRead: unused,
    markKeyRead: unused,
  };
  return { repository, rows };
}

function setup() {
  const notes = new Map<string, Note>([['n-1', note('n-1', 'alice')]]);
  /** ノートの公開中の版からのリンク先と、リンクを含む一文 */
  const links = new Map<string, { targetId: string; sentence: string }[]>();
  /** ノートの公開中の版の本文で呼んだ人と、呼んだ所の一文 */
  const mentions = new Map<string, NoteMention[]>();
  /** 公開中の版を書いた人の ID。なければノートの持ち主 */
  const writers = new Map<string, string>();
  /** まだ公開していないものも含む下書き。共同編集者の知らせだけが読む */
  const drafts = new Map<string, Pick<NoteDraft, 'id' | 'ownerId' | 'title' | 'deletedAt'>>();
  const coEditors = new Map<string, string[]>();
  const comments = new Map<string, StoredComment>();
  /** 公開中の版の書き出し */
  const excerpts = new Map<string, string>();
  const users = new Map<string, User>(
    ['alice', 'bob', 'carol'].map((id) => [id, user(id)] as const),
  );
  /** ノートをミュートしている人（`<人の ID>:<ノートの ID>`） */
  const muted = new Set<string>();
  /** 書いた人（ユーザーの ID）かタグ（鍵）をフォロー・ミュートしている人 */
  const followers = new Map<string, string[]>();
  const muters = new Map<string, string[]>();
  const sent: Mail[] = [];
  const refused = new Set<string>();
  let now = start;
  let seq = 0;
  const unused = async (): Promise<never> => {
    throw new Error('この操作では使わない');
  };
  const notifications = memoryNotifications();
  const deps = {
    settingGroups: memorySettingGroup('mailTemplates', null).settingGroups,
    notifications: notifications.repository,
    notes: {
      findById: async (id: string) => notes.get(id) ?? null,
      findOwnedIds: async (ids: string[], ownerId: string) =>
        ids.filter((id) => notes.get(id)?.owner.id === ownerId),
      listOutgoingLinks: async (id: string, readableBy: string): Promise<LinkedNote[]> =>
        (links.get(id) ?? []).flatMap(({ targetId, sentence }) => {
          const target = notes.get(targetId);
          if (target === undefined || target.deletedAt !== null) return [];
          if (target.visibility === 'private' && target.owner.id !== readableBy) return [];
          return [{ note: target, revision: 1, context: { heading: null, sentence } }];
        }),
      listMentions: async (id: string) => mentions.get(id) ?? [],
      findLinkPreviews: async (ids: string[]) =>
        ids.flatMap((id) => {
          const found = notes.get(id);
          return found === undefined ? [] : [{ note: found, excerpt: excerpts.get(id) ?? null }];
        }),
      findRevision: async (id: string) => ({
        author: person(writers.get(id) ?? notes.get(id)?.owner.id ?? ''),
      }),
      findDraftHead: async (id: string) => {
        const draft = drafts.get(id);
        if (draft === undefined) return null;
        return { ...draft, coEditors: (coEditors.get(id) ?? []).map(person) };
      },
    } as unknown as NoteRepository,
    comments: {
      findById: async (id: string) => comments.get(id) ?? null,
    } as unknown as CommentRepository,
    users: {
      findById: async (id: string) => users.get(id) ?? null,
      signIn: unused,
      findByEmail: unused,
      accessGeneration: unused,
      hasDisabledIn: unused,
      startedAt: unused,
      findBySsoIdentity: unused,
      findByHandle: unused,
      findActiveByHandles: unused,
      findByHandles: unused,
      searchActive: unused,
      updateProfile: unused,
      setAvatar: unused,
      usesStorageKey: unused,
      setRole: unused,
      setDisabled: unused,
      revokeAccess: unused,
      approve: unused,
      reject: unused,
      activeAdminContacts: unused,
      listActiveMailChoices: async () =>
        [...users.values()]
          .filter((u) => !u.disabled && !u.pending)
          .map(({ id, notificationMails }) => ({ id, notificationMails })),
      list: unused,
    } satisfies UserRepository,
    follows: {
      mutesNote: async (userId: string, noteId: string) => muted.has(`${userId}:${noteId}`),
      // 相手が人かタグかは、使う側が見分けるので、両方に入れて返す
      list: async (userId: string): Promise<Follows> => {
        const of = (people: Map<string, string[]>) =>
          [...people].filter(([, ids]) => ids.includes(userId)).map(([subject]) => subject);
        const tags = (people: Map<string, string[]>) =>
          of(people).map((subject) => ({ ...tagOf(subject), at: start }));
        const authors = (people: Map<string, string[]>) =>
          of(people).map((subject) => ({ author: person(subject), at: start }));
        return {
          tags: tags(followers),
          mutedTags: tags(muters),
          authors: authors(followers),
          mutedAuthors: authors(muters),
          mutedNotes: [],
        };
      },
      findAudience: async ({ ownerId, tags }: { ownerId: string; tags: TagKey[] }) => {
        const of = (people: Map<string, string[]>) =>
          [ownerId, ...tags.map(tagKeyText)].flatMap((subject) => people.get(subject) ?? []);
        return { followerIds: of(followers), muterIds: of(muters) };
      },
    },
    mailer: {
      send: async (mail: Mail) => {
        if (refused.has(mail.to)) throw new Error('受け取られなかった');
        sent.push(mail);
      },
    },
    ids: { newId: () => `nt-${++seq}` },
    clock: { now: () => now },
    webOrigin: 'https://knowledge.example.com',
  };
  return {
    deps,
    notes,
    links,
    mentions,
    writers,
    drafts,
    coEditors,
    comments,
    excerpts,
    users,
    muted,
    followers,
    muters,
    sent,
    refused,
    rows: notifications.rows,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe('notifyComment', () => {
  it('持ち主と返信先を書いた人への通知を作り、同じイベントを何度受けても増やさない', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob'));
    s.comments.set('c-2', comment('c-2', 'carol', { parentId: 'c-1' }));
    await notifyComment(s.deps, 'c-2');
    await notifyComment(s.deps, 'c-2');
    expect(s.rows.map((r) => [r.recipientId, r.kind, r.commentId])).toEqual([
      ['bob', 'reply', 'c-2'],
      ['alice', 'comment', 'c-2'],
    ]);
  });

  it('もう消したコメントや、見つからないノートのコメントは知らせない', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob', { deletedAt: start, body: '' }));
    s.comments.set('c-2', comment('c-2', 'bob', { noteId: 'n-gone' }));
    await notifyComment(s.deps, 'c-1');
    await notifyComment(s.deps, 'c-2');
    await notifyComment(s.deps, 'c-none');
    expect(s.rows).toEqual([]);
  });
});

describe('コメントのメンション', () => {
  const made = (s: ReturnType<typeof setup>) =>
    s.rows.map((r) => [r.recipientId, r.kind, r.commentId]);

  it('コメントを書いたら、本文で呼んだ人にも 1 回だけ知らせる', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob', { mentionedUserIds: ['bob', 'alice', 'carol'] }));
    await notifyComment(s.deps, 'c-1');
    await notifyComment(s.deps, 'c-1');
    expect(made(s)).toEqual([
      ['alice', 'comment', 'c-1'],
      ['carol', 'mention', 'c-1'],
    ]);
  });

  it('編集で足したメンションだけを知らせる。前に知らせた人・ノートの持ち主・返信先を書いた人には知らせない', async () => {
    const s = setup();
    s.users.set('dave', user('dave'));
    s.comments.set('c-1', comment('c-1', 'bob'));
    const reply = (mentionedUserIds: string[]) =>
      s.comments.set('c-2', comment('c-2', 'dave', { parentId: 'c-1', mentionedUserIds }));
    reply([]);
    await notifyEditedComment(s.deps, 'c-2');
    expect(made(s)).toEqual([]);
    reply(['alice', 'bob', 'carol', 'dave']);
    await notifyEditedComment(s.deps, 'c-2');
    // 外してから書き直しても、知らせ直さない
    reply([]);
    await notifyEditedComment(s.deps, 'c-2');
    reply(['carol']);
    await notifyEditedComment(s.deps, 'c-2');
    expect(made(s)).toEqual([['carol', 'mention', 'c-2']]);
  });

  it('ノートを読めない人と、無効か承認待ちの人には知らせない', async () => {
    const s = setup();
    s.users.set('dave', user('dave', { disabled: true }));
    s.users.set('erin', user('erin', { pending: true }));
    s.comments.set('c-1', comment('c-1', 'alice', { mentionedUserIds: ['dave', 'erin', 'gone'] }));
    await notifyComment(s.deps, 'c-1');
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'private' }));
    s.users.set('carol', user('carol', { role: 'admin' }));
    s.comments.set('c-2', comment('c-2', 'alice', { mentionedUserIds: ['bob', 'carol'] }));
    await notifyComment(s.deps, 'c-2');
    expect(s.rows).toEqual([]);
  });

  it('メールにはコメントを引き、コメントの場所を開く URL を書く。送る前に外したメンションは送らない', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'alice', { mentionedUserIds: ['bob', 'carol'] }));
    await notifyComment(s.deps, 'c-1');
    s.comments.set(
      'c-1',
      comment('c-1', 'alice', {
        body: '@carol 見てください',
        authorType: 'agent',
        mentionedUserIds: ['carol'],
      }),
    );
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1, dropped: 1 }));
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      [
        'carol@mail.example.com',
        '[Knowledge] aliceさん（AI）が「デプロイの手順」であなたにメンションしました',
      ],
    ]);
    expect(s.sent[0]?.text).toContain('> @carol 見てください');
    expect(s.sent[0]?.text).toContain(
      'https://knowledge.example.com/notes/n-1?comment=c-1&via=mail\n',
    );
  });

  it('管理画面で文面を変えていれば、その文面で送る', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob'));
    await notifyComment(s.deps, 'c-1');
    const { settingGroups } = memorySettingGroup('mailTemplates', {
      comment: { ja: { subject: '{{note}}に声が届きました', text: '開く: {{url}}' } },
    });
    await sendNotifications({ ...s.deps, settingGroups });
    expect(s.sent).toMatchObject([
      {
        subject: '「デプロイの手順」に声が届きました',
        text: '開く: https://knowledge.example.com/notes/n-1?comment=c-1&via=mail\n',
      },
    ]);
  });
});

describe('notifyMentions', () => {
  /** alice のノート n-1 の公開中の版の本文で、人を呼んでいる */
  function mentioned(...ids: string[]) {
    const s = setup();
    const mention = (...userIds: string[]) =>
      s.mentions.set(
        'n-1',
        userIds.map((userId) => ({ userId, sentence: `${userId} に聞く` })),
      );
    mention(...ids);
    const made = () => s.rows.map((r) => [r.recipientId, r.kind, r.actorId, r.commentId]);
    return { ...s, mention, made };
  }

  it('呼んだ人ごとに 1 つ作り、自分には知らせない', async () => {
    const s = mentioned('alice', 'bob', 'carol');
    await notifyMentions(s.deps, 'n-1');
    expect(s.made().filter(([to, , actor]) => to !== actor)).toEqual([
      ['bob', 'mention', 'alice', null],
      ['carol', 'mention', 'alice', null],
    ]);
  });

  it('公開し直しても、外して書き直しても、同じ人には知らせ直さず、足した人だけに知らせる', async () => {
    const s = mentioned('bob');
    await notifyMentions(s.deps, 'n-1');
    await notifyMentions(s.deps, 'n-1');
    await sendNotifications(s.deps);
    s.mention();
    await notifyMentions(s.deps, 'n-1');
    s.mention('bob', 'carol');
    await notifyMentions(s.deps, 'n-1');
    expect(s.made().map(([recipient]) => recipient)).toEqual(['bob', 'carol']);
  });

  it('同じノートのコメントで知らせた人にも、本文で呼べば知らせる', async () => {
    const s = mentioned('bob');
    s.comments.set('c-1', comment('c-1', 'alice', { mentionedUserIds: ['bob'] }));
    await notifyComment(s.deps, 'c-1');
    await notifyMentions(s.deps, 'n-1');
    expect(s.made()).toEqual([
      ['bob', 'mention', 'alice', 'c-1'],
      ['bob', 'mention', 'alice', null],
    ]);
  });

  it('無効な人には知らせない。読めないノートでは知らせず、読めるようになったら知らせる', async () => {
    const s = mentioned('bob', 'carol');
    s.users.set('carol', user('carol', { disabled: true }));
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'private' }));
    await notifyMentions(s.deps, 'n-1');
    s.notes.set('n-1', note('n-1', 'alice', { deletedAt: start }));
    await notifyMentions(s.deps, 'n-1');
    await notifyMentions(s.deps, 'n-gone');
    expect(s.rows).toEqual([]);
    s.notes.set('n-1', note('n-1', 'alice'));
    await notifyMentions(s.deps, 'n-1');
    expect(s.made().map(([recipient]) => recipient)).toEqual(['bob']);
  });

  it('送らずにやめたメンションは、また読めるようになったら知らせる', async () => {
    const s = mentioned('bob');
    await notifyMentions(s.deps, 'n-1');
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'private' }));
    expect((await sendNotifications(s.deps)).dropped).toBe(1);
    s.notes.set('n-1', note('n-1', 'alice'));
    await notifyMentions(s.deps, 'n-1');
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1 }));
  });

  it('メールには呼んだ所の一文を引く。送る前に外したメンションは送らない', async () => {
    const s = mentioned('bob', 'carol');
    await notifyMentions(s.deps, 'n-1');
    s.mention('bob');
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1, dropped: 1 }));
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      [
        'bob@mail.example.com',
        '[Knowledge] aliceさんが「デプロイの手順」であなたにメンションしました',
      ],
    ]);
    expect(s.sent[0]?.text).toContain('> bob に聞く');
    expect(s.sent[0]?.text).toContain('https://knowledge.example.com/notes/n-1?via=mail\n');
  });

  it('公開中の版を AI が書いていれば「（AI）」を添え、メールを止めた人には送らない', async () => {
    const s = mentioned('bob', 'carol');
    s.notes.set('n-1', note('n-1', 'alice', { lastEditedByType: 'agent' }));
    const { notificationMails } = user('carol');
    s.users.set(
      'carol',
      user('carol', { notificationMails: { ...notificationMails, mention: false } }),
    );
    await notifyMentions(s.deps, 'n-1');
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => m.subject)).toEqual([
      '[Knowledge] aliceさん（AI）が「デプロイの手順」であなたにメンションしました',
    ]);
    expect(s.rows.map((r) => r.outcome)).toEqual(['sent', 'mail_off']);
  });
});

describe('ほかの人が書いた版の通知', () => {
  it('本文のメンションとリンクは、公開中の版を書いた人からの知らせにする。書いた本人には知らせず、持ち主を呼べば持ち主に知らせる', async () => {
    const s = setup();
    s.writers.set('n-1', 'bob');
    s.notes.set('n-2', note('n-2', 'carol', { title: '障害の記録' }));
    s.notes.set('n-3', note('n-3', 'bob'));
    s.links.set('n-1', [
      { targetId: 'n-2', sentence: '' },
      { targetId: 'n-3', sentence: '' },
    ]);
    s.mentions.set('n-1', [
      { userId: 'alice', sentence: '' },
      { userId: 'bob', sentence: '' },
    ]);
    await notifyLinks(s.deps, 'n-1');
    await notifyMentions(s.deps, 'n-1');
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => m.to)).toEqual(['carol@mail.example.com', 'alice@mail.example.com']);
    expect(s.sent.map((m) => m.subject)).toEqual([
      '[Knowledge] bobさんが「デプロイの手順」から、あなたのノート「障害の記録」にリンクしました',
      '[Knowledge] bobさんが「デプロイの手順」であなたにメンションしました',
    ]);
  });
});

describe('共同編集者が自分を呼んだ本文と、自分のノートへのリンク', () => {
  it('公開した本人には知らせず、そのあとに持ち主が同じ本文を公開し直しても、持ち主からの知らせにしない', async () => {
    const s = setup();
    s.notes.set('n-3', note('n-3', 'bob'));
    s.links.set('n-1', [{ targetId: 'n-3', sentence: '' }]);
    s.mentions.set('n-1', [{ userId: 'bob', sentence: '' }]);
    s.writers.set('n-1', 'bob');
    await notifyFromNote(s.deps, 'n-1');
    await sendNotifications(s.deps);
    s.writers.set('n-1', 'alice');
    await notifyFromNote(s.deps, 'n-1');
    await sendNotifications(s.deps);
    expect(s.sent).toEqual([]);
    expect(s.rows.every((r) => r.recipientId === r.actorId)).toBe(true);
  });
});

describe('notifyCoEditors', () => {
  /** alice の、まだ公開していないノート n-9 の共同編集者を選んでいる */
  function invited(...ids: string[]) {
    const s = setup();
    s.drafts.set('n-9', { id: 'n-9', ownerId: 'alice', title: '引き継ぎ', deletedAt: null });
    s.coEditors.set('n-9', ids);
    return { ...s, made: () => s.rows.map((r) => [r.recipientId, r.kind, r.actorId]) };
  }

  it('まだ公開していないノートでも、選んだ人ごとに 1 つ作り、メールで知らせる。外して足し直しても知らせ直さない', async () => {
    const s = invited('bob');
    await notifyCoEditors(s.deps, 'n-9');
    s.coEditors.set('n-9', []);
    await notifyCoEditors(s.deps, 'n-9');
    s.coEditors.set('n-9', ['bob', 'carol']);
    await notifyCoEditors(s.deps, 'n-9');
    expect(s.made()).toEqual([
      ['bob', 'invited', 'alice'],
      ['carol', 'invited', 'alice'],
    ]);
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      [
        'bob@mail.example.com',
        '[Knowledge] aliceさんがあなたを「引き継ぎ」の共同編集者に追加しました',
      ],
      [
        'carol@mail.example.com',
        '[Knowledge] aliceさんがあなたを「引き継ぎ」の共同編集者に追加しました',
      ],
    ]);
    expect(s.sent[0]?.text).toContain('https://knowledge.example.com/notes/n-9?via=mail');
  });

  it('無効な人と、ゴミ箱のノートでは知らせない。送る前に外した人にも送らない', async () => {
    const s = invited('bob', 'carol');
    s.users.set('carol', user('carol', { disabled: true }));
    s.drafts.set('n-8', { id: 'n-8', ownerId: 'alice', title: '', deletedAt: start });
    s.coEditors.set('n-8', ['bob']);
    await notifyCoEditors(s.deps, 'n-9');
    await notifyCoEditors(s.deps, 'n-8');
    expect(s.made()).toEqual([['bob', 'invited', 'alice']]);
    s.coEditors.set('n-9', []);
    await sendNotifications(s.deps);
    expect(s.sent).toEqual([]);
    expect(s.rows.map((r) => r.outcome)).toEqual(['dropped']);
  });

  it('共同編集者に選んだことを知らせた人には、読める人に選んでも重ねて知らせない', async () => {
    const s = setup();
    s.notes.set(
      'n-1',
      note('n-1', 'alice', { visibility: 'restricted', readerIds: ['bob'], coEditorIds: ['bob'] }),
    );
    s.drafts.set('n-1', { id: 'n-1', ownerId: 'alice', title: 'デプロイの手順', deletedAt: null });
    s.coEditors.set('n-1', ['bob']);
    await notifyCoEditors(s.deps, 'n-1');
    await notifyReaders(s.deps, 'n-1');
    expect(s.rows.map((r) => r.kind)).toEqual(['invited']);
  });

  it('共同編集者から外れて、読める人だけになったら、読める人に選んだことを知らせる', async () => {
    const s = setup();
    s.drafts.set('n-1', { id: 'n-1', ownerId: 'alice', title: 'デプロイの手順', deletedAt: null });
    s.coEditors.set('n-1', ['bob']);
    await notifyFromNote(s.deps, 'n-1');
    s.coEditors.set('n-1', []);
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'restricted', readerIds: ['bob'] }));
    await notifyFromNote(s.deps, 'n-1');
    expect(s.rows.map((r) => r.kind)).toEqual(['invited', 'shared']);
  });

  it('自分を呼んだ本文を公開した共同編集者も、外れて読める人だけになったら、読める人に選んだことを知らせる', async () => {
    const s = setup();
    s.mentions.set('n-1', [{ userId: 'bob', sentence: '' }]);
    s.writers.set('n-1', 'bob');
    await notifyFromNote(s.deps, 'n-1');
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'restricted', readerIds: ['bob'] }));
    await notifyFromNote(s.deps, 'n-1');
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      [
        'bob@mail.example.com',
        '[Knowledge] aliceさんが「デプロイの手順」を読める人にあなたを指定しました',
      ],
    ]);
  });
});

describe('notifyReaders', () => {
  /** alice のノート n-1 を、指定した人だけに見せている */
  function chosen(...readerIds: string[]) {
    const s = setup();
    const choose = (...ids: string[]) =>
      s.notes.set('n-1', note('n-1', 'alice', { visibility: 'restricted', readerIds: ids }));
    choose(...readerIds);
    const made = () => s.rows.map((r) => [r.recipientId, r.kind, r.actorId]);
    return { ...s, choose, made };
  }

  it('指定した人ごとに 1 つ作る。配り直しても、外して足し直しても、同じ人には知らせ直さない', async () => {
    const s = chosen('bob');
    await notifyReaders(s.deps, 'n-1');
    await notifyReaders(s.deps, 'n-1');
    s.choose();
    await notifyReaders(s.deps, 'n-1');
    s.choose('bob', 'carol');
    await notifyReaders(s.deps, 'n-1');
    expect(s.made()).toEqual([
      ['bob', 'shared', 'alice'],
      ['carol', 'shared', 'alice'],
    ]);
  });

  it('同じノートの本文で呼んだことを知らせた人には、重ねて知らせない', async () => {
    const s = chosen('bob', 'carol');
    s.mentions.set('n-1', [{ userId: 'bob', sentence: 'bob に聞く' }]);
    await notifyMentions(s.deps, 'n-1');
    await notifyReaders(s.deps, 'n-1');
    expect(s.made()).toEqual([
      ['bob', 'mention', 'alice'],
      ['carol', 'shared', 'alice'],
    ]);
  });

  it('本文で呼んでも、指定していない人には知らせない', async () => {
    const s = chosen('bob');
    s.mentions.set('n-1', [{ userId: 'carol', sentence: 'carol に聞く' }]);
    await notifyMentions(s.deps, 'n-1');
    expect(s.made()).toEqual([]);
  });

  it('無効な人と、ないノート・ゴミ箱のノートでは知らせない', async () => {
    const s = chosen('bob');
    s.users.set('bob', user('bob', { disabled: true }));
    await notifyReaders(s.deps, 'n-1');
    await notifyReaders(s.deps, 'n-gone');
    s.users.set('bob', user('bob'));
    s.notes.set(
      'n-1',
      note('n-1', 'alice', { visibility: 'restricted', readerIds: ['bob'], deletedAt: start }),
    );
    await notifyReaders(s.deps, 'n-1');
    expect(s.made()).toEqual([]);
  });

  it('メールで知らせる。送る前に外した人と、全員に公開し直したノートでは送らない', async () => {
    const s = chosen('bob', 'carol');
    await notifyReaders(s.deps, 'n-1');
    s.choose('bob');
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1, dropped: 1 }));
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      [
        'bob@mail.example.com',
        '[Knowledge] aliceさんが「デプロイの手順」を読める人にあなたを指定しました',
      ],
    ]);
    expect(s.sent[0]?.text).toContain('https://knowledge.example.com/notes/n-1?via=mail\n');

    const opened = chosen('bob');
    await notifyReaders(opened.deps, 'n-1');
    opened.notes.set('n-1', note('n-1', 'alice'));
    expect(await sendNotifications(opened.deps)).toEqual(result({ dropped: 1 }));
  });

  it('このメールを止めた人には送らず、英語を選んだ人には英語で送る', async () => {
    const s = chosen('bob', 'carol');
    const { notificationMails } = user('bob');
    s.users.set('bob', user('bob', { notificationMails: { ...notificationMails, shared: false } }));
    s.users.set('carol', user('carol', { locale: 'en' }));
    await notifyReaders(s.deps, 'n-1');
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      ['carol@mail.example.com', '[Knowledge] alice gave you access to “デプロイの手順”'],
    ]);
  });
});

describe('メールの言語', () => {
  it('受け取る人が選んだ言語で書き、選んでいなければ日本語で書く', async () => {
    const s = setup();
    s.users.set('alice', user('alice', { locale: 'en' }));
    s.comments.set('c-1', comment('c-1', 'bob', { mentionedUserIds: ['carol'] }));
    await notifyComment(s.deps, 'c-1');
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      ['alice@mail.example.com', '[Knowledge] bob commented on “デプロイの手順”'],
      [
        'carol@mail.example.com',
        '[Knowledge] bobさんが「デプロイの手順」であなたにメンションしました',
      ],
    ]);
  });
});

describe('notifyLike', () => {
  it('持ち主への通知を、付けた人ごとに 1 回だけ作る。自分のノートへのいいねは知らせない', async () => {
    const s = setup();
    await notifyLike(s.deps, 'n-1', 'bob');
    await notifyLike(s.deps, 'n-1', 'bob');
    await notifyLike(s.deps, 'n-1', 'alice');
    await notifyLike(s.deps, 'n-gone', 'bob');
    expect(s.rows.map((r) => [r.recipientId, r.kind, r.actorId])).toEqual([
      ['alice', 'like', 'bob'],
    ]);
  });

  it('続けて付いたいいねは、初めの 1 つから決めた時間だけ待ち、件数を書いた 1 通にまとめる', async () => {
    const s = setup();
    await notifyLike(s.deps, 'n-1', 'bob');
    s.advance(LIKE_MAIL_WAIT_MS - 1);
    await notifyLike(s.deps, 'n-1', 'carol');
    expect(await sendNotifications(s.deps)).toEqual(result({}));
    s.advance(1);
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1 }));
    s.advance(LIKE_MAIL_WAIT_MS);
    expect(await sendNotifications(s.deps)).toEqual(result({}));
    expect(s.sent.map((m) => m.subject)).toEqual([
      '[Knowledge] あなたのノート「デプロイの手順」にいいねが 2 件付きました',
    ]);
    expect(s.rows.map((r) => r.outcome)).toEqual(['sent', 'sent']);
  });

  it('まとめたメールを送れなければ、その回は 1 度だけ試し、次の回にまとめて送り直す', async () => {
    const s = setup();
    await notifyLike(s.deps, 'n-1', 'bob');
    await notifyLike(s.deps, 'n-1', 'carol');
    s.advance(LIKE_MAIL_WAIT_MS);
    s.refused.add('alice@mail.example.com');
    expect((await sendNotifications(s.deps)).failed).toHaveLength(1);
    s.refused.clear();
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1 }));
    expect(s.sent[0]?.subject).toContain('2 件');
  });

  it('1 度に読む数より多いいいねをまとめたメールを送れなくても、ほかの人への知らせを同じ回に送る', async () => {
    const s = setup();
    for (let i = 0; i < 250; i++) await notifyLike(s.deps, 'n-1', `u-${i}`);
    s.advance(LIKE_MAIL_WAIT_MS);
    s.notes.set('n-2', note('n-2', 'carol'));
    s.comments.set('c-2', comment('c-2', 'bob', { noteId: 'n-2' }));
    await notifyComment(s.deps, 'c-2');
    s.refused.add('alice@mail.example.com');
    const { sent, failed } = await sendNotifications(s.deps);
    expect([sent, failed.length]).toEqual([1, 1]);
    expect(s.sent[0]?.to).toBe('carol@mail.example.com');
  });

  it('送る直前に読まれたら送らず、次の回に読んだものとして片付ける', async () => {
    const s = setup();
    await waitedLike(s, 'n-1', 'bob');
    const notifications = {
      ...s.deps.notifications,
      listPendingLikes: async (target: PendingNotification) => {
        for (const row of s.rows) row.read = true;
        return s.deps.notifications.listPendingLikes(target);
      },
    };
    expect(await sendNotifications({ ...s.deps, notifications })).toEqual(result());
    expect(s.sent).toEqual([]);
    expect(await sendNotifications(s.deps)).toEqual(result({ dropped: 1 }));
    expect(s.rows.map((r) => r.outcome)).toEqual(['read']);
  });
});

describe('notifyCommentLike', () => {
  it('コメントを書いた人への通知を、付けた人ごとに 1 回だけ作る。自分のコメントへのいいねと、消したコメントは知らせない', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob'));
    s.comments.set('c-gone', comment('c-gone', 'bob', { deletedAt: start }));
    await notifyCommentLike(s.deps, 'c-1', 'carol');
    await notifyCommentLike(s.deps, 'c-1', 'carol');
    await notifyCommentLike(s.deps, 'c-1', 'bob');
    await notifyCommentLike(s.deps, 'c-gone', 'carol');
    await notifyCommentLike(s.deps, 'c-none', 'carol');
    expect(s.rows.map((r) => [r.recipientId, r.kind, r.noteId, r.commentId, r.actorId])).toEqual([
      ['bob', 'like', 'n-1', 'c-1', 'carol'],
    ]);
  });

  it('メールにはコメントの本文を引き、そのコメントを開くリンクを書く。押した人は書かない', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob'));
    await notifyCommentLike(s.deps, 'c-1', 'carol');
    s.advance(LIKE_MAIL_WAIT_MS);
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      [
        'bob@mail.example.com',
        '[Knowledge] 「デプロイの手順」へのあなたのコメントにいいねが付きました',
      ],
    ]);
    expect(s.sent[0]?.text).toContain('> 3 番目は古いです');
    expect(s.sent[0]?.text).toContain('/notes/n-1?comment=c-1');
    expect(s.sent[0]?.text).not.toContain('carol');
  });

  it('送る前にコメントを消したか、書いた人がノートを読めなくなったら送らない', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob'));
    await notifyCommentLike(s.deps, 'c-1', 'carol');
    s.comments.set('c-1', comment('c-1', 'bob', { body: '', deletedAt: start }));
    s.advance(LIKE_MAIL_WAIT_MS);
    await sendNotifications(s.deps);

    s.comments.set('c-2', comment('c-2', 'bob'));
    await notifyCommentLike(s.deps, 'c-2', 'carol');
    s.advance(LIKE_MAIL_WAIT_MS);
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'private' }));
    await sendNotifications(s.deps);
    expect(s.sent).toEqual([]);
    expect(s.rows.map((r) => r.outcome)).toEqual(['dropped', 'dropped']);
  });
});

describe('notifyLinks', () => {
  /** bob のノート n-9 が、alice の n-1・n-2、carol の n-3、bob 自身の n-4 にリンクしている */
  function linked() {
    const s = setup();
    s.notes.set('n-2', note('n-2', 'alice', { title: '戻し方' }));
    s.notes.set('n-3', note('n-3', 'carol'));
    s.notes.set('n-4', note('n-4', 'bob'));
    s.notes.set('n-9', note('n-9', 'bob', { title: '障害対応のまとめ' }));
    const link = (...ids: string[]) =>
      s.links.set(
        'n-9',
        ids.map((targetId) => ({ targetId, sentence: `${targetId} を見る` })),
      );
    link('n-1', 'n-2', 'n-3', 'n-4');
    const made = () => s.rows.map((r) => [r.recipientId, r.kind, r.actorId, r.linkedNoteIds]);
    return { ...s, link, made };
  }

  it('リンクしたノートの持ち主ごとに 1 つにまとめて作り、自分のノートへのリンクは知らせない', async () => {
    const s = linked();
    await notifyLinks(s.deps, 'n-9');
    expect(s.made()).toEqual([
      ['alice', 'link', 'bob', ['n-1', 'n-2']],
      ['carol', 'link', 'bob', ['n-3']],
    ]);
  });

  it('公開し直しても同じリンクは知らせ直さず、足したリンクだけを知らせる', async () => {
    const s = linked();
    s.link('n-1');
    await notifyLinks(s.deps, 'n-9');
    await notifyLinks(s.deps, 'n-9');
    s.link('n-2');
    await notifyLinks(s.deps, 'n-9');
    // 外したリンクを戻しても、知らせ直さない
    s.link('n-1', 'n-2');
    await notifyLinks(s.deps, 'n-9');
    expect(s.made()).toEqual([
      ['alice', 'link', 'bob', ['n-1']],
      ['alice', 'link', 'bob', ['n-2']],
    ]);
  });

  it('読めないノートからのリンクは知らせず、読めるようになったら知らせる', async () => {
    const s = linked();
    s.link('n-1');
    s.notes.set('n-9', note('n-9', 'bob', { visibility: 'private' }));
    await notifyLinks(s.deps, 'n-9');
    s.notes.set('n-9', note('n-9', 'bob', { deletedAt: start }));
    await notifyLinks(s.deps, 'n-9');
    await notifyLinks(s.deps, 'n-gone');
    expect(s.rows).toEqual([]);
    s.notes.set('n-9', note('n-9', 'bob'));
    await notifyLinks(s.deps, 'n-9');
    expect(s.made()).toEqual([['alice', 'link', 'bob', ['n-1']]]);
  });

  it('メールには、送るときにまだリンクしているノートだけを、いまの題で書く', async () => {
    const s = linked();
    await notifyLinks(s.deps, 'n-9');
    s.link('n-2');
    s.notes.set('n-2', note('n-2', 'alice', { title: '新しい戻し方' }));
    // carol へは、リンクが残っていないので送らない
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1, dropped: 1 }));
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      [
        'alice@mail.example.com',
        '[Knowledge] bobさんが「障害対応のまとめ」から、あなたのノート「新しい戻し方」にリンクしました',
      ],
    ]);
    expect(s.sent[0]?.text).toContain('> n-2 を見る');
    expect(s.sent[0]?.text).toContain('https://knowledge.example.com/notes/n-9?via=mail\n');
  });

  it('持ち主が無効なノートへのリンクは、公開し直すたびに通知を作らないよう、はじめから除く', async () => {
    const s = linked();
    s.link('n-3');
    const target = note('n-3', 'carol');
    s.notes.set('n-3', { ...target, owner: { ...target.owner, disabled: true } });
    await notifyLinks(s.deps, 'n-9');
    expect(s.rows).toEqual([]);
  });

  it('メールを止めた人にも、同じリンクを公開のたびに知らせ直さない', async () => {
    const s = linked();
    const off: User['notificationMails'] = {
      published: 'off',
      comment: false,
      reply: false,
      mention: false,
      shared: false,
      invited: false,
      like: false,
      link: false,
      weekly: false,
    };
    s.users.set('alice', user('alice', { notificationMails: off }));
    await notifyLinks(s.deps, 'n-9');
    await sendNotifications(s.deps);
    const made = s.made();
    await notifyLinks(s.deps, 'n-9');
    expect(s.made()).toEqual(made);
  });

  it('送る前にリンク元が非公開になったら送らない', async () => {
    const s = linked();
    await notifyLinks(s.deps, 'n-9');
    s.notes.set('n-9', note('n-9', 'bob', { visibility: 'private' }));
    expect(await sendNotifications(s.deps)).toEqual(result({ dropped: 2 }));
  });

  it('送らずにやめたリンクは、リンク元がまた読めるようになったら知らせる', async () => {
    const s = linked();
    s.link('n-1');
    await notifyLinks(s.deps, 'n-9');
    s.notes.set('n-9', note('n-9', 'bob', { visibility: 'private' }));
    await sendNotifications(s.deps);
    s.notes.set('n-9', note('n-9', 'bob'));
    await notifyLinks(s.deps, 'n-9');
    await notifyLinks(s.deps, 'n-9');
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1 }));
    expect(s.sent.map((m) => m.to)).toEqual(['alice@mail.example.com']);
  });

  it('リンク元の公開中の版を AI が書いていれば「（AI）」を添え、持ち主が無効なら「利用を終了したユーザー」にする', async () => {
    const s = linked();
    s.link('n-1');
    s.notes.set(
      'n-9',
      note('n-9', 'bob', { title: '障害対応のまとめ', lastEditedByType: 'agent' }),
    );
    s.users.set('bob', user('bob', { disabled: true }));
    await notifyLinks(s.deps, 'n-9');
    await sendNotifications(s.deps);
    expect(s.sent[0]?.subject).toBe(
      '[Knowledge] 利用を終了したユーザーさん（AI）が「障害対応のまとめ」から、あなたのノート「デプロイの手順」にリンクしました',
    );
  });
});

/** いいねを付け、まとめて送るために待つ時間を過ぎたあとにする */
async function waitedLike(s: ReturnType<typeof setup>, noteId: string, userId: string) {
  await notifyLike(s.deps, noteId, userId);
  s.advance(LIKE_MAIL_WAIT_MS);
}

describe('sendNotifications', () => {
  it('受け取る人のメールに送り、送り終えたものは次の回に送らない', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob'));
    await notifyComment(s.deps, 'c-1');
    await waitedLike(s, 'n-1', 'carol');

    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 2 }));
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      ['alice@mail.example.com', '[Knowledge] bobさんが「デプロイの手順」にコメントしました'],
      [
        'alice@mail.example.com',
        '[Knowledge] あなたのノート「デプロイの手順」にいいねが付きました',
      ],
    ]);
    expect(s.sent[0]?.text).toContain(
      'https://knowledge.example.com/notes/n-1?comment=c-1&via=mail',
    );
    expect(s.sent[1]?.text).toContain('https://knowledge.example.com/notes/n-1?via=mail\n');

    expect(await sendNotifications(s.deps)).toEqual(result());
    expect(s.sent).toHaveLength(2);
  });

  it('名前と題とコメントは送るときのものを使い、無効になった人は「利用を終了したユーザー」にする', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob'));
    await notifyComment(s.deps, 'c-1');
    s.notes.set('n-1', note('n-1', 'alice', { title: '新しい題' }));
    s.comments.set(
      'c-1',
      comment('c-1', 'bob', {
        body: '書き直した',
        author: { id: 'bob', handle: 'bob', displayName: 'bob', disabled: true },
      }),
    );

    await sendNotifications(s.deps);
    expect(s.sent[0]?.subject).toBe(
      '[Knowledge] 利用を終了したユーザーさんが「新しい題」にコメントしました',
    );
    expect(s.sent[0]?.text).toContain('> 書き直した');
  });

  it('本文の文を選んで書いたコメントは、選んだ文もメールに引く', async () => {
    const s = setup();
    s.comments.set(
      'c-1',
      comment('c-1', 'bob', {
        quote: { exact: '金曜に出す', prefix: '次の版は', suffix: '。', revision: 1 },
      }),
    );
    await notifyComment(s.deps, 'c-1');
    await sendNotifications(s.deps);
    expect(s.sent[0]?.text).toContain('> 金曜に出す\n');
    expect(s.sent[0]?.text).toContain('> 3 番目は古いです\n');
    expect(s.sent[0]?.text).not.toContain('次の版は');
  });

  it('メールでも引用した旧価格にだけ取消線の印を付ける', async () => {
    const s = setup();
    s.comments.set(
      'c-1',
      comment('c-1', 'bob', {
        quote: {
          exact: '旧100円 新200円',
          prefix: '単価',
          suffix: '。',
          revision: 1,
          strikes: [[1, 5]],
        },
      }),
    );
    await notifyComment(s.deps, 'c-1');
    await sendNotifications(s.deps);
    expect(s.sent[0]?.text).toContain('> 旧~~100円~~ 新200円\n');
  });

  it('知らせる意味がなくなった通知は送らずに終える', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob'));
    s.comments.set('c-2', comment('c-2', 'carol', { parentId: 'c-1' }));
    await notifyComment(s.deps, 'c-2'); // bob への返信と alice へのコメント
    await waitedLike(s, 'n-1', 'carol'); // alice へのいいね
    // 持ち主が非公開にしたので、返信先を書いた bob はもう読めない。alice は無効になった
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'private' }));
    s.users.set('alice', user('alice', { disabled: true }));

    expect(await sendNotifications(s.deps)).toEqual(result({ dropped: 3 }));
    expect(s.sent).toEqual([]);
    expect(s.rows.map((r) => r.outcome)).toEqual(['dropped', 'dropped', 'dropped']);
  });

  it('消したコメント、ゴミ箱のノート、無効になった受け取る人には送らない', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'bob'));
    await notifyComment(s.deps, 'c-1');
    s.comments.set('c-1', comment('c-1', 'bob', { deletedAt: start, body: '' }));
    expect((await sendNotifications(s.deps)).dropped).toBe(1);

    await waitedLike(s, 'n-1', 'bob');
    s.notes.set('n-1', note('n-1', 'alice', { deletedAt: start }));
    expect((await sendNotifications(s.deps)).dropped).toBe(1);

    s.notes.set('n-1', note('n-1', 'alice'));
    await waitedLike(s, 'n-1', 'carol');
    s.users.set('alice', user('alice', { disabled: true }));
    expect((await sendNotifications(s.deps)).dropped).toBe(1);
    expect(s.sent).toEqual([]);
  });

  it('メールの再送時には共同編集者から外された管理者に本文を送らず、読める人には送る', async () => {
    const s = setup();
    s.users.set('carol', user('carol', { role: 'admin' }));
    const restricted = { visibility: 'restricted' as const, readerIds: ['bob'] };
    s.notes.set('n-1', note('n-1', 'alice', { ...restricted, coEditorIds: ['carol'] }));
    s.mentions.set('n-1', [
      { userId: 'bob', sentence: '限定の手順を確認してください' },
      { userId: 'carol', sentence: '限定の手順を確認してください' },
    ]);
    await notifyMentions(s.deps, 'n-1');
    s.refused.add('bob@mail.example.com');
    s.refused.add('carol@mail.example.com');
    expect((await sendNotifications(s.deps)).failed).toHaveLength(2);
    expect(s.sent).toEqual([]);

    s.notes.set('n-1', note('n-1', 'alice', restricted));
    s.refused.clear();
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1, dropped: 1 }));
    expect(s.sent.map((mail) => mail.to)).toEqual(['bob@mail.example.com']);
    expect(s.sent[0]?.text).toContain('限定の手順を確認してください');
  });

  it('送れなかった通知は残して次の回に送り直し、ほかの通知は送る', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'carol', { parentId: null }));
    s.comments.set('c-2', comment('c-2', 'carol', { parentId: 'c-0' }));
    s.comments.set('c-0', comment('c-0', 'bob'));
    await waitedLike(s, 'n-1', 'bob'); // alice へ
    await notifyComment(s.deps, 'c-2'); // bob への返信と alice へのコメント
    s.refused.add('alice@mail.example.com');

    const first = await sendNotifications(s.deps);
    expect(first.sent).toBe(1);
    expect(first.failed.map((f) => f.id)).toEqual(['nt-1', 'nt-3']);
    expect(s.sent.map((m) => m.to)).toEqual(['bob@mail.example.com']);

    s.refused.clear();
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 2 }));
    expect(s.sent.map((m) => m.to)).toEqual([
      'bob@mail.example.com',
      'alice@mail.example.com',
      'alice@mail.example.com',
    ]);
  });

  it('送れない通知がたまっても、あとから作った通知は次の回に送る', async () => {
    const s = setup();
    for (let i = 0; i < 101; i++) {
      s.notes.set(`n-${i}`, note(`n-${i}`, 'carol'));
      await notifyLike(s.deps, `n-${i}`, 'bob');
    }
    s.advance(LIKE_MAIL_WAIT_MS);
    s.refused.add('carol@mail.example.com');
    expect((await sendNotifications(s.deps)).failed).toHaveLength(100);

    s.advance(60_000);
    s.notes.set('n-alice', note('n-alice', 'alice'));
    await waitedLike(s, 'n-alice', 'bob');
    const second = await sendNotifications(s.deps);
    expect(s.sent.map((m) => m.to)).toEqual(['alice@mail.example.com']);
    expect(second.sent).toBe(1);
  });

  it('1 度に読む数より多くたまっていても、1 回で送り切る。送らないと決まる通知が並んでいても、あとの通知を待たせない', async () => {
    const s = setup();
    for (let i = 0; i < 250; i++) {
      s.users.set(`off-${i}`, user(`off-${i}`));
      s.users.set(`on-${i}`, user(`on-${i}`));
    }
    await notifyFirstShared(s.deps, 'n-1');
    for (let i = 0; i < 250; i++) s.users.set(`off-${i}`, user(`off-${i}`, { disabled: true }));
    // 送れなかった通知は、この回にはもう試さない
    s.refused.add('on-3@mail.example.com');
    const { sent, dropped, failed } = await sendNotifications(s.deps);
    // bob と carol も受け取る
    expect([sent, dropped, failed.length]).toEqual([251, 250, 1]);
    expect(s.rows.filter((r) => r.outcome === null).map((r) => r.recipientId)).toEqual(['on-3']);
  });

  it('止めるよう頼まれたら、送っているメールを記録し終えて、残りを次の回に送る（同じメールを 2 通送らない）', async () => {
    const s = setup();
    s.notes.set('n-carol', note('n-carol', 'carol'));
    await waitedLike(s, 'n-1', 'bob'); // alice へ
    await waitedLike(s, 'n-carol', 'bob'); // carol へ
    const stopping = { aborted: false };
    const mailer: Mailer = {
      send: async (mail) => {
        stopping.aborted = true;
        await s.deps.mailer.send(mail);
      },
    };
    const first = await sendNotifications({ ...s.deps, mailer, stopping });
    expect(first).toEqual(result({ sent: 1 }));

    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1 }));
    expect(s.sent.map((m) => m.to)).toEqual(['alice@mail.example.com', 'carol@mail.example.com']);
  });

  it('前のメールを待つ間に、ほかのジョブ処理が送り終えた通知と、画面で読まれた通知は送らない', async () => {
    const s = setup();
    s.notes.set('n-carol', note('n-carol', 'carol'));
    s.notes.set('n-bob', note('n-bob', 'bob'));
    await waitedLike(s, 'n-1', 'bob'); // alice へ
    await waitedLike(s, 'n-carol', 'bob'); // carol へ
    await waitedLike(s, 'n-bob', 'carol'); // bob へ
    const mailer: Mailer = {
      send: async (mail) => {
        await s.deps.mailer.send(mail);
        for (const row of s.rows) {
          if (row.recipientId === 'carol') row.outcome = 'sent';
          if (row.recipientId === 'bob') row.read = true;
        }
      },
    };
    expect(await sendNotifications({ ...s.deps, mailer })).toEqual(result({ sent: 1, dropped: 1 }));
    expect(s.sent.map((m) => m.to)).toEqual(['alice@mail.example.com']);
    expect(s.rows.map((r) => r.outcome)).toEqual(['sent', 'sent', 'read']);
  });

  it('メールのサーバーが黙っていて 1 通ごとに待たされても、ジョブの時間の上限より前にやめ、残りを次の回に送る', async () => {
    const s = setup();
    for (let i = 0; i < 100; i++) {
      s.notes.set(`n-${i}`, note(`n-${i}`, 'carol'));
      await notifyLike(s.deps, `n-${i}`, 'bob');
    }
    s.advance(LIKE_MAIL_WAIT_MS);
    const mailer: Mailer = {
      send: async () => {
        s.advance(30_000);
        throw new Error('時間切れ');
      },
    };
    const { failed } = await sendNotifications({ ...s.deps, mailer });
    expect(failed).toHaveLength(MAIL_RUN_LIMIT_MS / 30_000);
    expect((await sendNotifications(s.deps)).sent).toBe(100);
  });

  it('受け取る人が管理者でも、ほかの人の非公開ノートのことは知らせない', async () => {
    const s = setup();
    s.users.set('carol', user('carol', { role: 'admin' }));
    s.comments.set('c-1', comment('c-1', 'carol'));
    s.comments.set('c-2', comment('c-2', 'alice', { parentId: 'c-1' }));
    await notifyComment(s.deps, 'c-2'); // 持ち主 alice が管理者 carol に返信した
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'private' }));

    expect(await sendNotifications(s.deps)).toEqual(result({ dropped: 1 }));
    expect(s.sent).toEqual([]);
  });

  it('受け取る人がメールを止めた種類は送らない。ほかの種類とほかの人には送る', async () => {
    const s = setup();
    s.users.set(
      'alice',
      user('alice', {
        notificationMails: {
          published: 'all',
          comment: true,
          reply: true,
          mention: true,
          shared: true,
          invited: true,
          like: false,
          link: true,
          weekly: true,
        },
      }),
    );
    s.comments.set('c-1', comment('c-1', 'bob'));
    await waitedLike(s, 'n-1', 'bob');
    await notifyComment(s.deps, 'c-1');
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1, dropped: 1 }));
    expect(s.sent.map((m) => m.subject)).toEqual([
      '[Knowledge] bobさんが「デプロイの手順」にコメントしました',
    ]);
    expect(s.rows.map((r) => r.outcome)).toEqual(['mail_off', 'sent']);
  });

  it('ミュートしているノートの通知は、受け取る人には送らず、ミュートをやめたあとにも送らない。ほかの人には送る', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'alice', { mentionedUserIds: ['bob', 'carol'] }));
    s.muted.add('bob:n-1');
    await notifyComment(s.deps, 'c-1');
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1, dropped: 1 }));
    expect(s.sent.map((m) => m.to)).toEqual(['carol@mail.example.com']);
    // ミュートをやめれば画面の一覧に戻るので、知らせる意味がなくなったもの（dropped）とは分けて残す
    expect(s.rows.map((r) => r.outcome)).toEqual(['mail_off', 'sent']);

    s.muted.clear();
    expect(await sendNotifications(s.deps)).toEqual(result());
  });

  it('読者のときにミュートしたノートでも、引き継いで自分のものになっていれば送る', async () => {
    const s = setup();
    s.comments.set('c-1', comment('c-1', 'carol'));
    s.muted.add('bob:n-1');
    s.notes.set('n-1', note('n-1', 'bob'));
    await notifyComment(s.deps, 'c-1');
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1 }));
    expect(s.sent.map((m) => m.to)).toEqual(['bob@mail.example.com']);
  });

  it('ミュートしていて送らなかったメンションとリンクは、公開し直しても、ミュートをやめても知らせ直さない', async () => {
    const s = setup();
    s.mentions.set('n-1', [{ userId: 'bob', sentence: 'bob に聞く' }]);
    s.notes.set('n-2', note('n-2', 'bob'));
    s.links.set('n-1', [{ targetId: 'n-2', sentence: '手順を読む' }]);
    s.muted.add('bob:n-1');
    await notifyMentions(s.deps, 'n-1');
    await notifyLinks(s.deps, 'n-1');
    await sendNotifications(s.deps);
    expect(s.rows.map((r) => [r.kind, r.outcome])).toEqual([
      ['mention', 'mail_off'],
      ['link', 'mail_off'],
    ]);

    s.muted.clear();
    await notifyMentions(s.deps, 'n-1');
    await notifyLinks(s.deps, 'n-1');
    expect(s.rows).toHaveLength(2);
    expect(await sendNotifications(s.deps)).toEqual(result());
    expect(s.sent).toEqual([]);
  });

  it('ミュートしているノートが読めなくなっていたら、知らせる意味がなくなったものとしてやめ、読めるようになったら作り直す', async () => {
    const s = setup();
    s.mentions.set('n-1', [{ userId: 'bob', sentence: 'bob に聞く' }]);
    s.muted.add('bob:n-1');
    await notifyMentions(s.deps, 'n-1');
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'private' }));
    await sendNotifications(s.deps);
    s.notes.set('n-1', note('n-1', 'alice'));
    await notifyMentions(s.deps, 'n-1');
    await sendNotifications(s.deps);
    expect(s.rows.map((r) => r.outcome)).toEqual(['dropped', 'mail_off']);
    expect(s.sent).toEqual([]);
  });

  it('送る前に画面で読んだ通知は送らない', async () => {
    const s = setup();
    await waitedLike(s, 'n-1', 'bob');
    for (const row of s.rows) row.read = true;
    expect(await sendNotifications(s.deps)).toEqual(result({ dropped: 1 }));
    expect(s.rows.map((r) => r.outcome)).toEqual(['read']);
  });

  it('メールの終わりに、受け取るメールを選ぶ設定の URL を書く', async () => {
    const s = setup();
    await waitedLike(s, 'n-1', 'bob');
    await sendNotifications(s.deps);
    expect(s.sent[0]?.text).toContain(
      'https://knowledge.example.com/settings?via=mail#notification-mails',
    );
  });

  it('作ってから 24 時間のうちに送れなかった通知は、時間切れとしてあきらめる', async () => {
    const s = setup();
    await notifyLike(s.deps, 'n-1', 'bob');
    s.refused.add('alice@mail.example.com');
    s.advance(NOTIFICATION_GIVE_UP_MS);
    expect((await sendNotifications(s.deps)).failed).toHaveLength(1);

    s.refused.clear();
    s.advance(1);
    expect(await sendNotifications(s.deps)).toEqual(result({ expired: 1 }));
    expect(s.sent).toEqual([]);
    // 画面の一覧には出し続けるので、知らせる意味がなくなったもの（dropped）とは分けて残す
    expect(s.rows.map((r) => r.outcome)).toEqual(['expired']);
  });

  it('時間切れの通知が 1 度に読む数より多くたまっていても、新しい通知を同じ回に送る', async () => {
    const s = setup();
    for (let i = 0; i < 101; i++) await notifyLike(s.deps, 'n-1', `u-${i}`);
    s.advance(NOTIFICATION_GIVE_UP_MS + 1);
    await waitedLike(s, 'n-1', 'bob');
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1, expired: 101 }));
  });
});

describe('初めて公開したノートの知らせ', () => {
  const made = (s: ReturnType<typeof setup>) => s.rows.map((r) => [r.recipientId, r.kind]);
  /** メールの設定のうち、新しいノートの受け取り方だけを変える */
  const choose = (s: ReturnType<typeof setup>, id: string, published: 'following' | 'off') =>
    s.users.set(id, user(id, { notificationMails: { ...user(id).notificationMails, published } }));

  it('持ち主のほかの、有効な人の全員に 1 回だけ知らせる。何度受けても、公開し直しても増やさない', async () => {
    const s = setup();
    s.users.set('dave', user('dave', { disabled: true }));
    s.users.set('erin', user('erin', { pending: true }));
    await notifyFirstShared(s.deps, 'n-1');
    await notifyFirstShared(s.deps, 'n-1');
    await sendNotifications(s.deps);
    await notifyFirstShared(s.deps, 'n-1');
    expect(made(s)).toEqual([
      ['bob', 'published'],
      ['carol', 'published'],
    ]);
  });

  it('「受け取らない」の人には知らせず、「フォロー中」の人には、書いた人かタグをフォローしているときだけ知らせる', async () => {
    const s = setup();
    s.notes.set('n-1', note('n-1', 'alice', { tags: ['CSV'] }));
    for (const id of ['dave', 'erin']) s.users.set(id, user(id));
    choose(s, 'bob', 'off');
    for (const id of ['carol', 'dave', 'erin']) choose(s, id, 'following');
    s.followers.set('alice', ['bob', 'carol']);
    // タグは表記の違いを区別しない
    s.followers.set('csv', ['dave']);
    await notifyFirstShared(s.deps, 'n-1');
    expect(made(s)).toEqual([
      ['carol', 'published'],
      ['dave', 'published'],
    ]);
  });

  it('書いた人かタグをミュートしている人には、「すべて」でも、もう一方をフォローしていても知らせない', async () => {
    const s = setup();
    s.notes.set('n-1', note('n-1', 'alice', { tags: ['CSV'] }));
    choose(s, 'carol', 'following');
    s.muters.set('alice', ['bob']);
    s.muters.set('csv', ['carol']);
    s.followers.set('alice', ['carol']);
    await notifyFirstShared(s.deps, 'n-1');
    expect(made(s)).toEqual([]);
  });

  it('同じノートのメンションやリンクのメールが届く人には重ねない。その種類のメールを止めている人には知らせる', async () => {
    const s = setup();
    s.users.set('dave', user('dave'));
    s.notes.set('n-2', note('n-2', 'dave'));
    s.links.set('n-1', [{ targetId: 'n-2', sentence: '' }]);
    s.mentions.set('n-1', [
      { userId: 'bob', sentence: '' },
      { userId: 'carol', sentence: '' },
    ]);
    const { notificationMails } = user('carol');
    s.users.set(
      'carol',
      user('carol', { notificationMails: { ...notificationMails, mention: false } }),
    );
    await notifyFromNote(s.deps, 'n-1');
    await notifyFirstShared(s.deps, 'n-1');
    expect(made(s)).toEqual([
      ['dave', 'link'],
      ['bob', 'mention'],
      ['carol', 'mention'],
      ['carol', 'published'],
    ]);
  });

  it('読める人への指定と共同編集者への追加を知らせた人にも、公開したことは知らせる', async () => {
    const s = setup();
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'restricted', readerIds: ['bob'] }));
    await notifyReaders(s.deps, 'n-1');
    s.notes.set('n-1', note('n-1', 'alice'));
    await notifyFirstShared(s.deps, 'n-1');
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => [m.to, m.subject])).toEqual([
      ['bob@mail.example.com', '[Knowledge] aliceさんが「デプロイの手順」を公開しました'],
      ['carol@mail.example.com', '[Knowledge] aliceさんが「デプロイの手順」を公開しました'],
    ]);
  });

  it('送信待ちの間に最後のフォローを外した人には送らず、タグのフォローが残る人には一度だけ送る', async () => {
    const s = setup();
    s.notes.set('n-1', note('n-1', 'alice', { tags: ['CSV'] }));
    choose(s, 'bob', 'following');
    choose(s, 'carol', 'following');
    s.followers.set('alice', ['bob', 'carol']);
    s.followers.set('csv', ['carol']);
    await notifyFirstShared(s.deps, 'n-1');
    expect(made(s)).toEqual([
      ['bob', 'published'],
      ['carol', 'published'],
    ]);

    s.followers.delete('alice');
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => m.to)).toEqual(['carol@mail.example.com']);
    expect(s.rows.map((r) => r.outcome)).toEqual(['mail_off', 'sent']);

    s.followers.set('alice', ['bob', 'carol']);
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => m.to)).toEqual(['carol@mail.example.com']);
  });

  it('列で待つ間に、受け取り方をフォロー中に変えたか、書いた人かタグをミュートした人には送らない', async () => {
    const s = setup();
    s.notes.set('n-1', note('n-1', 'alice', { tags: ['CSV'] }));
    for (const id of ['dave', 'erin', 'frank']) s.users.set(id, user(id));
    await notifyFirstShared(s.deps, 'n-1');
    choose(s, 'bob', 'following');
    choose(s, 'carol', 'following');
    s.followers.set('csv', ['carol']);
    s.muters.set('alice', ['dave']);
    s.muters.set('csv', ['erin']);
    await sendNotifications(s.deps);
    expect(s.sent.map((m) => m.to)).toEqual(['carol@mail.example.com', 'frank@mail.example.com']);
    expect(s.rows.map((r) => r.outcome)).toEqual([
      'mail_off',
      'sent',
      'mail_off',
      'mail_off',
      'sent',
    ]);
  });

  it('列で待つ間に引き継いで自分のノートになっていたら、読者のときにミュートしていてもいなくても送らない', async () => {
    const s = setup();
    s.notes.set('n-1', note('n-1', 'alice'));
    await notifyFirstShared(s.deps, 'n-1');
    s.muted.add('bob:n-1');
    for (const owner of ['bob', 'carol']) {
      s.notes.set('n-1', note('n-1', owner));
      for (const row of s.rows) row.outcome = null;
      s.sent.length = 0;
      await sendNotifications(s.deps);
      expect(s.sent.map((m) => m.to)).not.toContain(`${owner}@mail.example.com`);
    }
  });

  it('自分がリンクした記録は、知らせたことに数えない', async () => {
    const s = setup();
    s.notes.set('n-2', note('n-2', 'bob'));
    s.links.set('n-1', [{ targetId: 'n-2', sentence: '' }]);
    s.writers.set('n-1', 'bob');
    await notifyLinks(s.deps, 'n-1');
    s.writers.set('n-1', 'alice');
    await notifyFirstShared(s.deps, 'n-1');
    expect(made(s)).toContainEqual(['bob', 'published']);
  });

  it('共同編集者が書いた版なら、その人にも知らせない', async () => {
    const s = setup();
    s.writers.set('n-1', 'bob');
    await notifyFirstShared(s.deps, 'n-1');
    expect(made(s)).toEqual([['carol', 'published']]);
  });

  it('知らせを作るときにもう公開ノートでないか、ゴミ箱にあれば知らせない', async () => {
    const s = setup();
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'private' }));
    s.notes.set('n-2', note('n-2', 'alice', { visibility: 'restricted', readerIds: ['bob'] }));
    s.notes.set('n-3', note('n-3', 'alice', { deletedAt: start }));
    for (const id of ['n-1', 'n-2', 'n-3', 'n-none']) await notifyFirstShared(s.deps, id);
    expect(made(s)).toEqual([]);
  });

  it('メールには持ち主の名前と題と書き出しを書く。書き出しがなければ引用しない', async () => {
    const s = setup();
    s.excerpts.set('n-1', 'まずタグを打ちます。');
    s.notes.set('n-2', note('n-2', 'alice', { title: '', lastEditedByType: 'agent' }));
    s.users.delete('carol');
    await notifyFirstShared(s.deps, 'n-1');
    await notifyFirstShared(s.deps, 'n-2');
    await sendNotifications(s.deps);
    expect(s.sent).toEqual([
      {
        to: 'bob@mail.example.com',
        subject: '[Knowledge] aliceさんが「デプロイの手順」を公開しました',
        text: `aliceさんが「デプロイの手順」を公開しました。

> まずタグを打ちます。

ノートを開く: https://knowledge.example.com/notes/n-1?via=mail

-- 
このメールは送信専用です。
メール通知が不要な方は、こちらで設定を変更できます: https://knowledge.example.com/settings?via=mail#notification-mails
`,
      },
      {
        to: 'bob@mail.example.com',
        subject: '[Knowledge] aliceさん（AI）が「無題」を公開しました',
        text: `aliceさん（AI）が「無題」を公開しました。

ノートを開く: https://knowledge.example.com/notes/n-2?via=mail

-- 
このメールは送信専用です。
メール通知が不要な方は、こちらで設定を変更できます: https://knowledge.example.com/settings?via=mail#notification-mails
`,
      },
    ]);
  });

  it('送る前に公開ノートでなくなったか、「受け取らない」に変えたか、ノートをミュートしたら送らない', async () => {
    const s = setup();
    s.users.set('dave', user('dave'));
    s.notes.set('n-2', note('n-2', 'alice'));
    await notifyFirstShared(s.deps, 'n-1');
    await notifyFirstShared(s.deps, 'n-2');
    s.notes.set('n-1', note('n-1', 'alice', { visibility: 'restricted', readerIds: ['bob'] }));
    choose(s, 'bob', 'off');
    s.muted.add('carol:n-2');
    expect(await sendNotifications(s.deps)).toEqual(result({ sent: 1, dropped: 5 }));
    expect(s.sent.map((m) => m.to)).toEqual(['dave@mail.example.com']);
  });
});

describe('purgePublishedNotifications', () => {
  it('送り終えて 30 日たった、初めて公開した知らせを消し、消した数を返す', async () => {
    const asked: Date[] = [];
    const notifications = {
      deletePublished: async (before: Date) => {
        asked.push(before);
        return 3;
      },
    };
    const clock = { now: () => new Date('2026-12-31T10:00:00+09:00') };
    expect(await purgePublishedNotifications({ notifications, clock })).toBe(3);
    expect(asked).toEqual([new Date('2026-12-01T10:00:00+09:00')]);
  });
});
