import { describe, expect, it } from 'vitest';
import type { AdminUserSummary, AuditEntry, AuditLogRecord } from '../domain/audit.js';
import { MailNotConfiguredError } from '../domain/mail-server.js';
import type { Note, Viewer } from '../domain/note.js';
import type {
  AdminUserListQuery,
  Mail,
  NoteTransfer,
  NoteTransferRefusal,
  SiteSettings,
  User,
  UserRepository,
} from '../ports/index.js';
import {
  approveUser,
  changeUserRole,
  getSiteSettings,
  listAuditLogs,
  listUsers,
  readNoteAsAdmin,
  rejectUser,
  revokeUserAccess,
  setUserDisabled,
  siteSettings,
  transferUserNotes,
  updateSiteSettings,
} from './admin.js';
import { memorySettingGroup } from './memory-setting-group.js';

const now = new Date('2026-12-15T10:00:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'u-admin', role: 'admin' };
const member: Viewer = { kind: 'session', userId: 'u-member', role: 'member' };
const adminToken: Viewer = {
  kind: 'token',
  userId: 'u-admin',
  tokenId: 't-1',
  scopes: ['notes:write'],
};

const bob: User = {
  id: 'u-bob',
  handle: 'bob',
  displayName: '鈴木 ボブ',
  email: 'bob@example.com',
  role: 'member',
  disabled: false,
  pending: false,
  editorMode: null,
  locale: null,
  notificationMails: {
    published: 'all',
    shared: true,
    invited: true,
    comment: true,
    reply: true,
    mention: true,
    like: true,
    link: true,
    weekly: true,
  },
  avatarId: null,
  profileConfirmed: true,
  siteGuideSeen: true,
  introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
  pickedNoteIds: [],
};

function setup() {
  const audits: AuditEntry[] = [];
  const sent: Mail[] = [];
  const listed: AdminUserListQuery[] = [];
  const users = new Map([[bob.id, bob]]);
  /** いまの管理者（リポジトリが変更のトランザクションの中で読む役割） */
  const admins = new Set(['u-admin']);
  const summary: AdminUserSummary = { ...bob, lastLoginAt: null };
  /** 承認待ちなら changes のとおりに変える（承認と却下） */
  const settle = (id: string, audit: AuditEntry, changes: Partial<User>) => {
    const user = users.get(id);
    if (user === undefined) return null;
    if (audit.actorId !== null && !admins.has(audit.actorId)) return 'actor_not_admin';
    if (!user.pending) return user;
    audits.push(audit);
    const changed = { ...user, ...changes, pending: false };
    users.set(id, changed);
    return changed;
  };
  const repository: UserRepository = {
    signIn: async () => bob,
    accessGeneration: async () => 0,
    findByEmail: async () => null,
    hasDisabledIn: async () => false,
    startedAt: async () => new Date(0),
    findBySsoIdentity: async () => null,
    findById: async (id) => users.get(id) ?? null,
    findByHandle: async () => null,
    findActiveByHandles: async () => [],
    findByHandles: async () => [],
    searchActive: async () => [],
    updateProfile: async () => null,
    setAvatar: async () => false,
    usesStorageKey: async () => false,
    setRole: async (id, role, audit) => {
      const user = users.get(id);
      if (user === undefined) return null;
      if (audit.actorId !== null && !admins.has(audit.actorId)) return 'actor_not_admin';
      if (user.role !== role) audits.push(audit);
      const changed = { ...user, role };
      users.set(id, changed);
      return changed;
    },
    approve: async (id, audit) => settle(id, audit, {}),
    reject: async (id, audit) => settle(id, audit, { disabled: true }),
    setDisabled: async (id, disabled, audit) => {
      const user = users.get(id);
      if (user === undefined) return null;
      if (audit.actorId !== null && !admins.has(audit.actorId)) return 'actor_not_admin';
      const changed = { ...user, disabled, pending: false };
      users.set(id, changed);
      return changed;
    },
    revokeAccess: async (id, audit) => {
      const user = users.get(id);
      if (user === undefined) return null;
      if (audit.actorId !== null && !admins.has(audit.actorId)) return 'actor_not_admin';
      audits.push(audit);
      return user;
    },
    listActiveMailChoices: async () => [],
    activeAdminContacts: async () => [],
    list: async (q) => {
      listed.push(q);
      return [summary];
    },
  };
  const record: AuditLogRecord = {
    id: 'a-1',
    actor: null,
    action: 'user.role_changed',
    targetId: bob.id,
    targetUser: null,
    detail: 'admin',
    at: now,
  };
  const deps = {
    users: repository,
    auditLogs: {
      add: async (entry: AuditEntry) => {
        audits.push(entry);
      },
      list: async () => [record],
    },
    settingGroups: memorySettingGroup('mailTemplates', null).settingGroups,
    mailer: {
      send: async (mail: Mail) => {
        sent.push(mail);
      },
    },
    clock: { now: () => now },
  };
  return { deps, audits, users, admins, summary, record, sent, listed };
}

describe('ユーザーの承認', () => {
  it('承認待ちの人を承認すると、監査ログに残し、本人にログインできるとメールで知らせる', async () => {
    const { deps, audits, users, sent } = setup();
    users.set(bob.id, { ...bob, pending: true });
    expect(await approveUser(deps, admin, bob.id)).toEqual({ kind: 'approved', user: bob });
    expect(audits).toEqual([
      { actorId: 'u-admin', action: 'user.approved', targetId: bob.id, detail: null, at: now },
    ]);
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ['bob@example.com', '[Knowledge] ログインできるようになりました'],
    ]);
  });

  it('知らせのメールは、承認した人が選んだ言語で書く', async () => {
    const { deps, users, sent } = setup();
    users.set(bob.id, { ...bob, pending: true, locale: 'en' });
    await approveUser(deps, admin, bob.id);
    expect(sent.map((m) => m.subject)).toEqual(['[Knowledge] You can now log in']);
  });

  it('管理画面で文面を変えていれば、知らせのメールをその文面で送る', async () => {
    const { deps, users, sent } = setup();
    users.set(bob.id, { ...bob, pending: true });
    const { settingGroups } = memorySettingGroup('mailTemplates', {
      approved: { ja: { subject: 'ようこそ', text: '使えます' } },
    });
    await approveUser({ ...deps, settingGroups }, admin, bob.id);
    expect(sent).toMatchObject([{ subject: 'ようこそ', text: '使えます\n' }]);
  });

  it('承認待ちでなければ何もせず、いまのユーザーを返す（メールも監査ログもなし）', async () => {
    const { deps, audits, sent } = setup();
    expect(await approveUser(deps, admin, bob.id)).toEqual({ kind: 'approved', user: bob });
    expect(audits).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('知らせのメールを送れなければ承認せず、承認待ちのまま。押し直せば承認してメールが届く', async () => {
    const { deps, audits, users, sent } = setup();
    users.set(bob.id, { ...bob, pending: true });
    const send = deps.mailer.send;
    deps.mailer.send = async () => {
      throw new Error('SMTP が落ちている');
    };
    await expect(approveUser(deps, admin, bob.id)).rejects.toThrow('SMTP が落ちている');
    expect(users.get(bob.id)?.pending).toBe(true);
    expect(audits).toEqual([]);
    deps.mailer.send = send;
    expect(await approveUser(deps, admin, bob.id)).toEqual({ kind: 'approved', user: bob });
    expect(sent.map((m) => m.to)).toEqual(['bob@example.com']);
  });

  it('メールのサーバーを設定していなければ、知らせずに承認する', async () => {
    const { deps, users } = setup();
    users.set(bob.id, { ...bob, pending: true });
    deps.mailer.send = async () => {
      throw new MailNotConfiguredError();
    };
    expect(await approveUser(deps, admin, bob.id)).toEqual({ kind: 'approved', user: bob });
  });

  it('いない人は not_found、一般の人と管理者のトークンは forbidden', async () => {
    const { deps } = setup();
    expect(await approveUser(deps, admin, 'u-none')).toEqual({ kind: 'not_found' });
    for (const viewer of [member, adminToken]) {
      expect(await approveUser(deps, viewer, bob.id)).toEqual({ kind: 'forbidden' });
    }
  });
});

describe('ユーザーの無効化', () => {
  it('セッションを確かめたあとに外された管理者は、変える時点で forbidden になる', async () => {
    const { deps, users, admins } = setup();
    admins.delete('u-admin');
    for (const disabled of [true, false]) {
      expect(await setUserDisabled(deps, admin, bob.id, disabled)).toEqual({ kind: 'forbidden' });
    }
    expect(users.get(bob.id)).toEqual(bob);
  });

  it('承認を知らせている間にほかの管理者が却下したら、承認は disabled になり、無効のまま残る', async () => {
    const { deps, users, audits } = setup();
    users.set(bob.id, { ...bob, pending: true });
    const mailer = { send: async () => void (await rejectUser(deps, admin, bob.id)) };
    expect(await approveUser({ ...deps, mailer }, admin, bob.id)).toEqual({ kind: 'disabled' });
    expect(users.get(bob.id)?.disabled).toBe(true);
    expect(audits.map(({ action }) => action)).toEqual(['user.disabled']);
  });

  it('承認を知らせている間に管理者でなくなったら、承認しない', async () => {
    const { deps, users, admins } = setup();
    const waiting = { ...bob, pending: true };
    users.set(bob.id, waiting);
    const mailer = { send: async () => void admins.delete('u-admin') };
    expect(await approveUser({ ...deps, mailer }, admin, bob.id)).toEqual({ kind: 'forbidden' });
    expect(users.get(bob.id)).toEqual(waiting);
  });
});

describe('ログインとトークンの一括失効', () => {
  it('管理者の画面からだけでき、操作した人と日時を監査ログに残す', async () => {
    const { deps, audits, admins } = setup();
    for (const viewer of [member, adminToken]) {
      expect(await revokeUserAccess(deps, viewer, bob.id)).toEqual({ kind: 'forbidden' });
    }
    expect(await revokeUserAccess(deps, admin, 'u-none')).toEqual({ kind: 'not_found' });
    expect(audits).toEqual([]);
    expect(await revokeUserAccess(deps, admin, bob.id)).toEqual({ kind: 'revoked', user: bob });
    expect(audits).toEqual([
      {
        actorId: 'u-admin',
        action: 'user.access_revoked',
        targetId: bob.id,
        detail: null,
        at: now,
      },
    ]);
    admins.delete('u-admin');
    expect(await revokeUserAccess(deps, admin, bob.id)).toEqual({ kind: 'forbidden' });
  });
});

describe('無効のユーザーのノートの引き継ぎ', () => {
  const alice = { userId: 'u-alice', handle: 'alice', displayName: 'アリス' };
  const transferSetup = (result: number | NoteTransferRefusal = 3) => {
    const { deps } = setup();
    const transfers: NoteTransfer[] = [];
    const notes = {
      transferNotes: async (transfer: NoteTransfer) => {
        transfers.push(transfer);
        return result;
      },
    };
    const findActiveByHandles = async (handles: string[]) =>
      handles.includes(alice.handle) ? [alice] : [];
    return { deps: { ...deps, users: { ...deps.users, findActiveByHandles }, notes }, transfers };
  };

  it('引き継いだ数を返し、だれのノートを、だれに、いくつ引き継いだかを監査ログに残す', async () => {
    const { deps, transfers } = transferSetup();
    expect(await transferUserNotes(deps, admin, bob.id, 'alice')).toEqual({
      kind: 'transferred',
      count: 3,
    });
    expect(transfers).toMatchObject([
      {
        fromId: bob.id,
        toId: alice.userId,
        audit: {
          actorId: 'u-admin',
          action: 'user.notes_transferred',
          targetId: bob.id,
          at: now,
        },
      },
    ]);
    expect(transfers[0]?.detail(['a', 'b', 'c'])).toBe(
      '{"to":"alice","count":3,"noteIds":["a","b","c"]}',
    );
  });

  it('一般の人と管理者のトークンは forbidden。いない人と、引き継ぐ人が見つからないときは、何も変えない', async () => {
    const { deps, transfers } = transferSetup();
    for (const viewer of [member, adminToken]) {
      expect(await transferUserNotes(deps, viewer, bob.id, 'alice')).toEqual({ kind: 'forbidden' });
    }
    expect(await transferUserNotes(deps, admin, 'u-none', 'alice')).toEqual({ kind: 'not_found' });
    expect(await transferUserNotes(deps, admin, bob.id, 'nobody')).toEqual({
      kind: 'recipient_not_found',
    });
    expect(transfers).toEqual([]);
  });

  it.each([
    ['actor_not_admin', 'forbidden'],
    ['owner_not_disabled', 'not_disabled'],
    ['recipient_not_active', 'recipient_not_found'],
  ] as const)('書くときに %s なら %s', async (refusal, kind) => {
    const { deps } = transferSetup(refusal);
    expect(await transferUserNotes(deps, admin, bob.id, 'alice')).toEqual({ kind });
  });
});

describe('管理', () => {
  const everyone = { q: '', filter: null, after: null, limit: 20 };

  it('管理者のセッションだけがユーザーの一覧と監査ログを読める。一般の人と管理者のトークンは forbidden', async () => {
    const { deps, summary, record } = setup();
    expect(await listUsers(deps, admin, everyone)).toEqual([summary]);
    expect(await listAuditLogs(deps, admin, null, 20)).toEqual([record]);
    for (const viewer of [member, adminToken]) {
      expect(await listUsers(deps, viewer, everyone)).toBe('forbidden');
      expect(await listAuditLogs(deps, viewer, null, 20)).toBe('forbidden');
    }
  });

  it('ユーザーを探す文字は、全角と半角・大文字と小文字をそろえ、先頭の @ を除いて比べる', async () => {
    const { deps, listed } = setup();
    await listUsers(deps, admin, { ...everyone, q: '＠Ｂob', filter: 'disabled' });
    expect(listed).toEqual([{ text: 'bob', filter: 'disabled', after: null, limit: 20 }]);
  });

  it('役割を変えると、変えた人と変えたあとの役割を監査ログに残す', async () => {
    const { deps, audits } = setup();
    expect(await changeUserRole(deps, admin, bob.id, 'admin')).toEqual({
      kind: 'changed',
      user: { ...bob, role: 'admin' },
    });
    expect(audits).toEqual([
      {
        actorId: 'u-admin',
        action: 'user.role_changed',
        targetId: bob.id,
        detail: 'admin',
        at: now,
      },
    ]);
  });

  it('一般の人とトークンは変えられず、自分の役割も変えられない。いない人は not_found', async () => {
    const { deps, audits, users } = setup();
    expect(await changeUserRole(deps, member, bob.id, 'admin')).toEqual({ kind: 'forbidden' });
    expect(await changeUserRole(deps, adminToken, bob.id, 'admin')).toEqual({ kind: 'forbidden' });
    expect(await changeUserRole(deps, admin, 'u-admin', 'member')).toEqual({ kind: 'own_role' });
    expect(await changeUserRole(deps, admin, 'u-404', 'admin')).toEqual({ kind: 'not_found' });
    expect(audits).toEqual([]);
    expect(users.get(bob.id)?.role).toBe('member');
  });

  it('セッションを確かめたあとに外された管理者（同時に外し合った後の方）は、変える時点で forbidden になる', async () => {
    const { deps, audits, users, admins } = setup();
    admins.delete('u-admin');
    expect(await changeUserRole(deps, admin, bob.id, 'admin')).toEqual({ kind: 'forbidden' });
    expect(audits).toEqual([]);
    expect(users.get(bob.id)?.role).toBe('member');
  });
});

const note = (over: Partial<Note> = {}): Note => ({
  readerIds: [],
  coEditorIds: [],
  id: 'n-1',
  owner: { id: bob.id, handle: bob.handle, displayName: bob.displayName, disabled: false },
  published: true,
  title: 'ボブのノート',
  body: '本文',
  renderedHtml: '<p>本文</p>',
  headings: [],
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  visibility: 'private',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  revision: 1,
  createdAt: now,
  updatedAt: now,
  firstPublishedAt: now,
  deletedAt: null,
  acceptsComments: true,
  successorId: null,
  ...over,
});

describe('管理者としてノートを読む', () => {
  const withNote = (n: Note) => {
    const s = setup();
    return {
      ...s,
      deps: { ...s.deps, notes: { findById: async (id: string) => (id === n.id ? n : null) } },
    };
  };

  it('ほかの人の非公開ノートを返し、読んだ管理者とノートを監査ログに残す', async () => {
    const n = note();
    const { deps, audits } = withNote(n);
    expect(await readNoteAsAdmin(deps, admin, n.id)).toEqual({ kind: 'found', note: n });
    expect(audits).toEqual([
      { actorId: 'u-admin', action: 'note.read_by_admin', targetId: n.id, detail: null, at: now },
    ]);
  });

  it('監査ログに残せなければ、ノートを返さない', async () => {
    const n = note();
    const { deps } = withNote(n);
    const failing = {
      ...deps,
      auditLogs: {
        ...deps.auditLogs,
        add: async () => {
          throw new Error('監査ログを書けない');
        },
      },
    };
    await expect(readNoteAsAdmin(failing, admin, n.id)).rejects.toThrow('監査ログを書けない');
  });

  it('公開ノートと自分のノートは、監査ログに残さずに返す', async () => {
    for (const n of [
      note({ visibility: 'public' }),
      note({ owner: { ...note().owner, id: 'u-admin' } }),
    ]) {
      const { deps, audits } = withNote(n);
      expect(await readNoteAsAdmin(deps, admin, n.id)).toEqual({ kind: 'found', note: n });
      expect(audits).toEqual([]);
    }
  });

  it('一般の人と管理者のトークンは forbidden。ゴミ箱のノートとないノートは not_found。どれも残さない', async () => {
    const n = note();
    const { deps, audits } = withNote(n);
    expect(await readNoteAsAdmin(deps, member, n.id)).toEqual({ kind: 'forbidden' });
    expect(await readNoteAsAdmin(deps, adminToken, n.id)).toEqual({ kind: 'forbidden' });
    expect(await readNoteAsAdmin(deps, admin, 'n-404')).toEqual({ kind: 'not_found' });
    const trashed = withNote(note({ deletedAt: now }));
    expect(await readNoteAsAdmin(trashed.deps, admin, n.id)).toEqual({ kind: 'not_found' });
    expect([...audits, ...trashed.audits]).toEqual([]);
  });
});

describe('全体設定', () => {
  const withSettings = (stored: SiteSettings | null) => {
    const audits: AuditEntry[] = [];
    let current = stored;
    let beforeUpdate = () => {};
    const deps = {
      siteSettings: {
        get: async () => current,
        update: async (settings: SiteSettings, base: SiteSettings | null, audit: AuditEntry) => {
          beforeUpdate();
          if (JSON.stringify(base) !== JSON.stringify(current)) return false;
          current = settings;
          audits.push(audit);
          return true;
        },
      },
      clock: { now: () => now },
    };
    return {
      deps,
      audits,
      saved: () => current,
      /** 読んでから書くまでの間に、ほかの管理者が保存したことにする */
      savedByOther: (settings: SiteSettings) => {
        beforeUpdate = () => {
          current = settings;
          beforeUpdate = () => {};
        };
      },
    };
  };

  const initial: SiteSettings = {
    defaultEditorMode: 'live',
    searchParaphrases: [],
    fileMaxMib: 100,
    uploadQuotaGib: null,
    showProfileEmail: false,
    linkCards: true,
    linkCardExcludedHosts: [],
    timeZone: 'Asia/Tokyo',
  };

  it('一度も保存していなければ、エディタの既定値はライブプレビューで、言い換えの辞書は空', async () => {
    const { deps } = withSettings(null);
    expect(await siteSettings(deps)).toEqual(initial);
    expect(await getSiteSettings(deps, admin)).toEqual(initial);
  });

  it('管理者が変えると保存し、変えたあとの設定を監査ログに残す。同じ値なら書かない', async () => {
    const { deps, audits, saved } = withSettings(null);
    const source: SiteSettings = {
      defaultEditorMode: 'source',
      searchParaphrases: [],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
    };
    const done = { kind: 'saved', settings: source };
    expect(await updateSiteSettings(deps, admin, source, initial)).toEqual(done);
    expect(saved()).toEqual(source);
    expect(await updateSiteSettings(deps, admin, source, source)).toEqual(done);
    expect(audits).toEqual([
      {
        actorId: 'u-admin',
        action: 'settings.changed',
        targetId: null,
        detail:
          '{"defaultEditorMode":"source","searchParaphrases":[],"fileMaxMib":100,"uploadQuotaGib":null,"showProfileEmail":false,"linkCards":true,"linkCardExcludedHosts":[],"timeZone":"Asia/Tokyo"}',
        at: now,
      },
    ]);
  });

  it('言い換えの辞書だけを変えても保存して監査ログに残し、同じ辞書なら書かない', async () => {
    const zero = ['先頭の0が消える', '先頭ゼロが落ちる'];
    const { deps, audits, saved } = withSettings({
      defaultEditorMode: 'live',
      searchParaphrases: [],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
    });
    const next: SiteSettings = {
      defaultEditorMode: 'live',
      searchParaphrases: [zero],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
    };
    const done = { kind: 'saved', settings: next };
    expect(await updateSiteSettings(deps, admin, next, initial)).toEqual(done);
    expect(saved()).toEqual(next);
    expect(
      await updateSiteSettings(
        deps,
        admin,
        {
          defaultEditorMode: 'live',
          searchParaphrases: [[...zero]],
          fileMaxMib: 100,
          uploadQuotaGib: null,
          showProfileEmail: false,
          linkCards: true,
          linkCardExcludedHosts: [],
          timeZone: 'Asia/Tokyo',
        },
        next,
      ),
    ).toEqual(done);
    expect(audits.map((a) => a.detail)).toEqual([JSON.stringify(next)]);
  });

  it('リンクのカードを止めるだけでも保存し、止める前に開いた画面からの保存では戻さない', async () => {
    const { deps, saved } = withSettings(initial);
    const stopped = { ...initial, linkCards: false };
    expect(await updateSiteSettings(deps, admin, stopped, initial)).toEqual({
      kind: 'saved',
      settings: stopped,
    });
    const other = { ...initial, fileMaxMib: 200 };
    expect(await updateSiteSettings(deps, admin, other, initial)).toEqual({
      kind: 'changed',
      current: stopped,
    });
    expect(saved()).toEqual(stopped);
  });

  it('カードにしないサイトを足すだけでも保存し、足す前に開いた画面からの保存では消さない', async () => {
    const { deps, saved } = withSettings(initial);
    const excluded = { ...initial, linkCardExcludedHosts: ['example.com'] };
    expect(await updateSiteSettings(deps, admin, excluded, initial)).toEqual({
      kind: 'saved',
      settings: excluded,
    });
    const other = { ...initial, fileMaxMib: 200 };
    expect(await updateSiteSettings(deps, admin, other, initial)).toEqual({
      kind: 'changed',
      current: excluded,
    });
    expect(saved()).toEqual(excluded);
  });

  it('一般の人と管理者のトークンは、読むのも変えるのも forbidden', async () => {
    const { deps, audits } = withSettings(null);
    for (const viewer of [member, adminToken]) {
      expect(await getSiteSettings(deps, viewer)).toBe('forbidden');
      expect(
        await updateSiteSettings(
          deps,
          viewer,
          {
            defaultEditorMode: 'source',
            searchParaphrases: [],
            fileMaxMib: 100,
            uploadQuotaGib: null,
            showProfileEmail: false,
            linkCards: true,
            linkCardExcludedHosts: [],
            timeZone: 'Asia/Tokyo',
          },
          initial,
        ),
      ).toEqual({ kind: 'forbidden' });
    }
    expect(audits).toEqual([]);
  });

  describe('開いたあとに、ほかの管理者が変えていたとき', () => {
    const others: SiteSettings = {
      defaultEditorMode: 'live',
      searchParaphrases: [['稟議', '決裁']],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
    };
    const mine: SiteSettings = {
      defaultEditorMode: 'live',
      searchParaphrases: [['PC', 'パソコン']],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
    };

    it('何も変えず、いまの設定を返す。いまの設定をもとに送り直せば変わる', async () => {
      const { deps, audits, saved } = withSettings(others);
      const changed = { kind: 'changed', current: others };
      expect(await updateSiteSettings(deps, admin, mine, initial)).toEqual(changed);
      expect(saved()).toEqual(others);
      expect(audits).toEqual([]);

      const done = { kind: 'saved', settings: mine };
      expect(await updateSiteSettings(deps, admin, mine, others)).toEqual(done);
    });

    it('読んでから書くまでの間に変わっても、上書きしない', async () => {
      const { deps, audits, saved, savedByOther } = withSettings(null);
      savedByOther(others);
      const changed = { kind: 'changed', current: others };
      expect(await updateSiteSettings(deps, admin, mine, initial)).toEqual(changed);
      expect(saved()).toEqual(others);
      expect(audits).toEqual([]);
    });

    it('読んでから書くまでの間に同じ内容が保存されたら、保存済みにする', async () => {
      const { deps, audits, savedByOther } = withSettings(null);
      savedByOther(mine);
      const done = { kind: 'saved', settings: mine };
      expect(await updateSiteSettings(deps, admin, mine, initial)).toEqual(done);
      expect(audits).toEqual([]);
    });

    it('もう送った内容になっていれば、応答だけが届かなかった保存の送り直しとして、そのまま返す', async () => {
      const { deps, audits } = withSettings(mine);
      const done = { kind: 'saved', settings: mine };
      expect(await updateSiteSettings(deps, admin, mine, initial)).toEqual(done);
      expect(audits).toEqual([]);
    });
  });
});
