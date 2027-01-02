import {
  type AdminUserListQuery,
  type ApiTokenRepository,
  type AuditLogRepository,
  authorSearchText,
  avatarStorageKey,
  type LoginCodeRepository,
  listMentionCandidates,
  type SessionRepository,
  type SiteSettingsRepository,
  type SsoIdentity,
  SsoLinkUnconfirmedError,
  type StorageCleanupRepository,
  type UserProfileChanges,
  type UserRepository,
  type UserRole,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { newSession } from '../testing/new-session.js';

/** 共通テストに渡すもの */
export interface UserRepositoryFixture {
  repository: UserRepository;
  /** setRole が書いた監査ログを読む */
  auditLogs: AuditLogRepository;
  /** 画面のセッション。有効に戻すときに消えることを確かめる */
  sessions: SessionRepository;
  /** API トークンと、ログインのコードとリンク。まとめて失効させると使えなくなることを確かめる */
  tokens: ApiTokenRepository;
  loginCodes: LoginCodeRepository;
  /** 全体設定。書いた監査ログは auditLogs で読む */
  siteSettings: SiteSettingsRepository;
  /** repository と同じ予約の表に書くもの。create の時点で予約はない */
  cleanups: StorageCleanupRepository;
  /** ログイン方式と紐付いていないユーザーを書き、ID を返す。管理者や無効のユーザーを用意するのに使う */
  insertUser(user: {
    email: string;
    handle: string;
    role: UserRole;
    disabled: boolean;
  }): Promise<string>;
}

/**
 * ユーザーの保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 */
export function describeUserRepository(name: string, create: () => Promise<UserRepositoryFixture>) {
  describe(`UserRepository: ${name}`, () => {
    /** ほかのテストと重ならない SSO の ID */
    const newSso = () => ({ issuer: 'https://idp.example.com', subject: crypto.randomUUID() });
    const at = new Date('2026-11-27T10:00:00.123+09:00');
    /** ほかのテストと重ならないアドレス */
    const newEmail = () => `user-${crypto.randomUUID().slice(0, 8)}@example.com`;

    it('startedAt は、初めてログインした日時を返す。またログインしても変わらない', async () => {
      const { repository } = await create();
      const email = newEmail();
      const user = await repository.signIn(email, at);
      await repository.signIn(email, new Date(at.getTime() + 1000));
      expect(await repository.startedAt(user.id)).toEqual(at);
    });

    it('所属と興味の順を確認し、応答が来なかった同じ変更だけは受け付ける', async () => {
      const { repository } = await create();
      const user = await repository.signIn(newEmail(), at);
      const initial = { affiliation: '', bio: '', interests: [] };
      const intro = { ...initial, affiliation: '開発部', interests: ['和食', '洋食'] };
      const save = {
        baseDisplayName: user.displayName,
        displayName: '山田',
        baseIntroduction: initial,
        introduction: { ...intro, savedAt: at },
      };
      const first = await repository.updateProfile(user.id, save);
      expect(first).toMatchObject({ displayName: '山田', introduction: intro });
      expect(await repository.updateProfile(user.id, save)).toEqual(first);
      for (const stale of [
        { ...save, displayName: '別の名前' },
        { ...save, introduction: { ...save.introduction, affiliation: '' } },
        { ...save, introduction: { ...save.introduction, interests: ['洋食', '和食'] } },
        { ...save, introduction: { ...save.introduction, bio: '追記' } },
      ]) {
        expect(await repository.updateProfile(user.id, stale)).toBeNull();
        expect(await repository.findById(user.id)).toEqual(first);
      }
      for (const baseIntroduction of [
        { ...intro, affiliation: '' },
        { ...intro, interests: ['洋食', '和食'] },
      ]) {
        expect(
          await repository.updateProfile(user.id, {
            baseIntroduction,
            introduction: { ...intro, bio: '追記', savedAt: at },
          }),
        ).toBeNull();
        expect(await repository.findById(user.id)).toEqual(first);
      }
    });

    it('同じ自己紹介からの並行保存で、先に確定した内容と表示名が両方残る', async () => {
      const { repository } = await create();
      const user = await repository.signIn(newEmail(), at);
      const results = await Promise.all(
        ['山田', '加藤'].map((displayName) =>
          repository.updateProfile(user.id, {
            displayName,
            baseIntroduction: { affiliation: '', bio: '', interests: [] },
            introduction: { affiliation: '', bio: displayName, interests: [], savedAt: at },
          }),
        ),
      );
      const saved = results.filter((r) => r !== null);
      expect(saved).toHaveLength(1);
      expect(await repository.findById(user.id)).toEqual(saved[0]);
      expect(saved[0]?.introduction.bio).toBe(saved[0]?.displayName);
      expect(
        await repository.updateProfile(user.id, {
          baseDisplayName: user.displayName,
          displayName: '古い操作',
        }),
      ).toBeNull();
    });

    it('初めてログインした人は、@ の前をユーザー名と表示名にして、一般・有効・エディタ未設定のユーザーとして作る', async () => {
      const f = await create();
      const email = newEmail();
      const user = await f.repository.signIn(email, at);
      const handle = email.split('@')[0];
      expect(user).toEqual({
        id: expect.any(String),
        handle,
        displayName: handle,
        email,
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
        profileConfirmed: false,
        siteGuideSeen: false,
        introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
        pickedNoteIds: [],
      });
      expect(await f.repository.findById(user.id)).toEqual(user);
      expect(await f.repository.findByEmail(email)).toEqual(user);
    });

    it('displayName を渡すと、作るユーザーの表示名にする。ユーザー名は @ の前のままで、もういる人の表示名は変えない', async () => {
      const f = await create();
      const email = newEmail();
      const user = await f.repository.signIn(email, at, { displayName: '佐藤 美紀' });
      expect(user).toMatchObject({
        handle: email.split('@')[0],
        displayName: '佐藤 美紀',
        profileConfirmed: false,
      });
      expect(await f.repository.signIn(email, at, { displayName: '鈴木 美紀' })).toEqual(user);
    });

    it('newUser.pending なら、作るユーザーを承認待ちにする。もういる人の状態は変えない', async () => {
      const f = await create();
      const email = newEmail();
      const user = await f.repository.signIn(email, at, { pending: true });
      expect(user.pending).toBe(true);
      expect(await f.repository.signIn(email, at)).toEqual(user);
      const active = await f.repository.signIn(newEmail(), at);
      expect((await f.repository.signIn(active.email, at, { pending: true })).pending).toBe(false);
    });

    it('admin なら、作るユーザーを管理者にして監査ログに残す。もういる人の役割は変えない', async () => {
      const f = await create();
      const created = await f.repository.signIn(newEmail(), at, { admin: true });
      expect(created.role).toBe('admin');
      const member = await f.repository.signIn(newEmail(), at);
      expect((await f.repository.signIn(member.email, at, { admin: true })).role).toBe('member');
      await f.repository.signIn(created.email, at, { admin: true });
      const logs = (await f.auditLogs.list(null, 100)).filter(
        (l) => l.targetId === created.id || l.targetId === member.id,
      );
      expect(logs).toMatchObject([
        { action: 'user.role_changed', actor: null, targetId: created.id, detail: 'admin', at },
      ]);
    });

    describe('SSO の ID との紐付け', () => {
      it('もういる人には、本人だと確かめたときだけ紐付ける。確かめていなければ何も変えずに投げる', async () => {
        const f = await create();
        const existing = await f.repository.signIn(newEmail(), at);
        const sso = newSso();
        expect(await f.repository.findBySsoIdentity(sso)).toBeNull();
        await expect(f.repository.signIn(existing.email, at, { sso })).rejects.toThrow(
          SsoLinkUnconfirmedError,
        );
        expect(await f.repository.findBySsoIdentity(sso)).toBeNull();
        expect(await f.repository.signIn(existing.email, at, { sso, linkConfirmedAt: 0 })).toEqual(
          existing,
        );
        expect(await f.repository.findBySsoIdentity(sso)).toEqual(existing);
        // 紐付いたあとは、確かめ直さなくてよい
        expect(await f.repository.signIn(existing.email, at, { sso })).toEqual(existing);
      });

      it('いない人なら、確かめなくても作って紐付ける。同じ人の初めてのログインが重なっても、どちらも入れる', async () => {
        const f = await create();
        const sso = newSso();
        const address = newEmail();
        const [a, b] = await Promise.all(
          [1, 2].map(() => f.repository.signIn(address, at, { sso })),
        );
        expect(b).toEqual(a);
        const email = newEmail();
        const created = await f.repository.signIn(email, at, { sso: newSso(), pending: true });
        expect(created).toMatchObject({ email, pending: true });
      });

      it('新しく紐付けたときだけ、相手の発行者を監査ログに残す', async () => {
        const f = await create();
        const sso = newSso();
        const user = await f.repository.signIn(newEmail(), at);
        await Promise.all(
          [1, 2].map(() => f.repository.signIn(user.email, at, { sso, linkConfirmedAt: 0 })),
        );
        const logs = (await f.auditLogs.list(null, 100)).filter((l) => l.targetId === user.id);
        expect(logs).toMatchObject([
          { action: 'user.sso_linked', actor: { id: user.id }, detail: sso.issuer, at },
        ]);
      });

      it('紐付いたあとは、アドレスが違っても同じ人を返し、その人のアドレスを変えない', async () => {
        const f = await create();
        const sso = newSso();
        const user = await f.repository.signIn(newEmail(), at, { sso });
        const other = await f.repository.signIn(newEmail(), at);
        expect(await f.repository.signIn(other.email, at, { sso })).toEqual(user);
      });

      it('ID が同じでも、発行者が違えばほかの人', async () => {
        const f = await create();
        const sso = newSso();
        await f.repository.signIn(newEmail(), at, { sso });
        expect(
          await f.repository.findBySsoIdentity({ ...sso, issuer: 'https://other.example.com' }),
        ).toBeNull();
      });
    });

    it('承認すると有効にして監査ログに残す。承認待ちでなければ何もしない。いない人は null', async () => {
      const f = await create();
      const pending = await f.repository.signIn(newEmail(), at, { pending: true });
      const audit = {
        actorId: null,
        action: 'user.approved' as const,
        targetId: pending.id,
        detail: null,
        at,
      };
      const approved = { ...pending, pending: false };
      expect(await f.repository.approve(pending.id, audit)).toEqual(approved);
      expect(await f.repository.approve(pending.id, audit)).toEqual(approved);
      // 承認したあとに、古い一覧から却下しても止めない
      expect(await f.repository.reject(pending.id, audit)).toEqual(approved);
      expect((await f.repository.findById(pending.id))?.pending).toBe(false);
      const logs = (await f.auditLogs.list(null, 100)).filter((l) => l.targetId === pending.id);
      expect(logs.map((l) => [l.action, l.actor, l.targetUser?.id])).toEqual([
        ['user.approved', null, pending.id],
      ]);
      expect(await f.repository.approve(crypto.randomUUID(), audit)).toBeNull();
      expect(await f.repository.approve('not-a-uuid', audit)).toBeNull();
    });

    it('却下した人は承認しても有効にならず、監査ログにも残らない', async () => {
      const f = await create();
      const pending = await f.repository.signIn(newEmail(), at, { pending: true });
      const audit = { actorId: null, targetId: pending.id, detail: null, at };
      const rejected = { ...pending, pending: false, disabled: true };
      const reject = () => f.repository.reject(pending.id, { ...audit, action: 'user.disabled' });
      expect(await reject()).toEqual(rejected);
      expect(await reject()).toEqual(rejected);
      expect(await f.repository.approve(pending.id, { ...audit, action: 'user.approved' })).toEqual(
        rejected,
      );
      expect(await f.repository.findById(pending.id)).toEqual(rejected);
      const logs = (await f.auditLogs.list(null, 100)).filter((l) => l.targetId === pending.id);
      expect(logs.map((l) => l.action)).toEqual(['user.disabled']);
    });

    it('有効な管理者のアドレスを返す。一般の人と無効な管理者は含めない', async () => {
      const f = await create();
      const prefix = `admins-${crypto.randomUUID().slice(0, 8)}`;
      for (const [suffix, role, disabled] of [
        ['a', 'admin', false],
        ['b', 'admin', true],
        ['c', 'member', false],
      ] as const) {
        await f.insertUser({
          email: `${prefix}-${suffix}@example.com`,
          handle: `${prefix}-${suffix}`,
          role,
          disabled,
        });
      }
      const contacts = async () =>
        (await f.repository.activeAdminContacts()).filter((c) => c.email.startsWith(prefix));
      const email = `${prefix}-a@example.com`;
      expect(await contacts()).toEqual([{ email, locale: null }]);
      const admin = await f.repository.findByEmail(email);
      await f.repository.updateProfile(admin?.id ?? '', { locale: 'en' });
      expect(await contacts()).toEqual([{ email, locale: 'en' }]);
    });

    it('同じアドレスでもう一度ログインしたら同じユーザーを返す', async () => {
      const f = await create();
      const email = newEmail();
      const first = await f.repository.signIn(email, at);
      expect(await f.repository.signIn(email, at)).toEqual(first);
    });

    it('違うアドレスは違うユーザーになる。@ の前が同じなら、ユーザー名に -2、-3 と番号を付ける', async () => {
      const f = await create();
      const local = `same-${crypto.randomUUID().slice(0, 8)}`;
      const a = await f.repository.signIn(`${local}@example.com`, at);
      const b = await f.repository.signIn(`${local}@sub.example.com`, at);
      const c = await f.repository.signIn(`${local}@other.example.com`, at);
      expect(new Set([a.id, b.id, c.id]).size).toBe(3);
      expect([a.handle, b.handle, c.handle]).toEqual([local, `${local}-2`, `${local}-3`]);
      expect(b.displayName).toBe(local);
    });

    it('同じアドレスで同時にログインしても、ユーザーは 1 人だけ作る', async () => {
      const f = await create();
      const email = newEmail();
      const users = await Promise.all([1, 2, 3].map(() => f.repository.signIn(email, at)));
      expect(new Set(users.map((u) => u.id)).size).toBe(1);
    });

    it('ログイン方式と紐付いていないユーザーともアドレスでつなぎ、役割と状態はそのまま返す', async () => {
      const f = await create();
      const email = newEmail();
      const id = await f.insertUser({
        email,
        handle: `linked-${crypto.randomUUID().slice(0, 8)}`,
        role: 'admin',
        disabled: true,
      });
      expect(await f.repository.signIn(email, at)).toMatchObject({
        id,
        role: 'admin',
        disabled: true,
      });
    });

    it('アドレスで探す。いなければ null', async () => {
      const f = await create();
      expect(await f.repository.findByEmail(newEmail())).toBeNull();
    });

    it('同じ受信箱（+ から後ろを除いたアドレス）に無効な人がいるか。有効と承認待ちの人は数えない', async () => {
      const f = await create();
      const domain = `d-${crypto.randomUUID().slice(0, 8)}.example.com`;
      for (const local of ['gone', 'tagged+a+b']) {
        await f.insertUser({
          email: `${local}@${domain}`,
          handle: `${local}-${domain}`,
          role: 'member',
          disabled: true,
        });
      }
      await f.repository.signIn(`active@${domain}`, at);
      await f.repository.signIn(`waiting@${domain}`, at, { pending: true });
      for (const [mailbox, expected] of [
        [`gone@${domain}`, true],
        [`tagged@${domain}`, true],
        [`active@${domain}`, false],
        [`waiting@${domain}`, false],
        [`one@${domain}`, false],
        [`gone@sub.${domain}`, false],
      ] as const) {
        expect([mailbox, await f.repository.hasDisabledIn(mailbox)]).toEqual([mailbox, expected]);
      }
    });

    it('自分の設定は書いた項目だけ変え、変えたユーザーを返す。ログインし直しても変わらない', async () => {
      const f = await create();
      const d = newEmail();
      const user = await f.repository.signIn(d, at);
      const other = await f.repository.signIn(newEmail(), at);
      expect(await f.repository.updateProfile(user.id, { editorMode: 'source' })).toEqual({
        ...user,
        editorMode: 'source',
      });
      expect(await f.repository.updateProfile(user.id, { editorMode: 'live' })).toEqual({
        ...user,
        editorMode: 'live',
      });
      expect(await f.repository.updateProfile(user.id, {})).toEqual({
        ...user,
        editorMode: 'live',
      });
      expect((await f.repository.findById(user.id))?.editorMode).toBe('live');
      expect((await f.repository.signIn(d, at)).editorMode).toBe('live');
      expect((await f.repository.findById(other.id))?.editorMode).toBeNull();
    });

    it('表示する言語は、選んだ言語になり、ログインで渡した言語では変わらない', async () => {
      const f = await create();
      const d = newEmail();
      const user = await f.repository.signIn(d, at);
      expect(user.locale).toBeNull();
      expect(await f.repository.updateProfile(user.id, { locale: 'en' })).toEqual({
        ...user,
        locale: 'en',
      });
      expect((await f.repository.signIn(d, at, { locale: 'ja' })).locale).toBe('en');
      expect((await f.repository.findById(user.id))?.locale).toBe('en');
    });

    it('ログインで渡した言語は、新しく作る人（承認待ちも）と、まだ選んでいない人に残す', async () => {
      const f = await create();
      const pending = await f.repository.signIn(newEmail(), at, { pending: true, locale: 'en' });
      expect(pending).toMatchObject({ pending: true, locale: 'en' });
      const d = newEmail();
      const { id } = await f.repository.signIn(d, at);
      expect((await f.repository.signIn(d, at, { locale: 'en' })).locale).toBe('en');
      expect((await f.repository.findById(id))?.locale).toBe('en');
    });

    it('listActiveMailChoices は、有効な人だけの、メールの受け取り方を返す', async () => {
      const f = await create();
      const [active, waiting, left] = [
        await f.repository.signIn(newEmail(), at),
        await f.repository.signIn(newEmail(), at, { pending: true }),
        await f.repository.signIn(newEmail(), at),
      ];
      await f.repository.setDisabled(left.id, true, {
        actorId: null,
        action: 'user.disabled',
        targetId: left.id,
        detail: null,
        at,
      });
      await f.repository.updateProfile(active.id, { notificationMails: { published: 'off' } });
      const ids = [active.id, waiting.id, left.id];
      const { notificationMails } = active;
      expect(
        (await f.repository.listActiveMailChoices()).filter((c) => ids.includes(c.id)),
      ).toEqual([{ id: active.id, notificationMails: { ...notificationMails, published: 'off' } }]);
    });

    it('通知のメールは、書いた種類だけ受け取るかを変える', async () => {
      const f = await create();
      const d = newEmail();
      const { id } = await f.repository.signIn(d, at);
      const mails = async (changes: UserProfileChanges) =>
        (await f.repository.updateProfile(id, changes))?.notificationMails;
      const on = {
        published: 'all',
        comment: true,
        reply: true,
        mention: true,
        shared: true,
        invited: true,
        like: true,
        link: true,
        weekly: true,
      };
      expect(await mails({ notificationMails: { like: false } })).toEqual({ ...on, like: false });
      expect(await mails({ notificationMails: { published: 'following' } })).toMatchObject({
        published: 'following',
        like: false,
      });
      await mails({ notificationMails: { published: 'all' } });
      expect(await mails({ notificationMails: { shared: false } })).toMatchObject({
        shared: false,
      });
      expect(await mails({ notificationMails: { shared: true } })).toMatchObject({ shared: true });
      expect(await mails({ notificationMails: { invited: false } })).toMatchObject({
        invited: false,
      });
      expect(await mails({ notificationMails: { invited: true } })).toMatchObject({
        invited: true,
      });
      expect(
        await mails({ notificationMails: { reply: false, mention: false, link: false } }),
      ).toEqual({ ...on, reply: false, mention: false, like: false, link: false });
      const saved = { ...on, reply: false, mention: false, link: false, weekly: false };
      expect(
        await mails({ notificationMails: { like: true, weekly: false, comment: undefined } }),
      ).toEqual(saved);
      expect((await f.repository.findById(id))?.notificationMails).toEqual(saved);
      expect((await f.repository.signIn(d, at)).notificationMails).toEqual(saved);
    });

    it('作ったばかりのユーザーは表示名を決めておらず、表示名を変えると決めたことになる（戻らない）', async () => {
      const f = await create();
      const d = newEmail();
      const user = await f.repository.signIn(d, at);
      expect(user.profileConfirmed).toBe(false);
      expect(await f.repository.updateProfile(user.id, { editorMode: 'live' })).toMatchObject({
        profileConfirmed: false,
      });
      expect(await f.repository.updateProfile(user.id, { displayName: '山田 太郎' })).toEqual({
        ...user,
        editorMode: 'live',
        displayName: '山田 太郎',
        profileConfirmed: true,
      });
      expect(await f.repository.updateProfile(user.id, { displayName: 'やまだ' })).toMatchObject({
        displayName: 'やまだ',
        profileConfirmed: true,
      });
      expect(await f.repository.signIn(d, at)).toMatchObject({
        displayName: 'やまだ',
        profileConfirmed: true,
      });
      expect(await f.repository.findByHandle(user.handle)).toMatchObject({ displayName: 'やまだ' });
    });

    it('案内を見たことを覚え、ほかの設定を変えても、入り直しても戻らない', async () => {
      const f = await create();
      const d = newEmail();
      const user = await f.repository.signIn(d, at);
      expect(await f.repository.updateProfile(user.id, { siteGuideSeen: true })).toEqual({
        ...user,
        siteGuideSeen: true,
      });
      expect(await f.repository.updateProfile(user.id, { locale: 'en' })).toMatchObject({
        siteGuideSeen: true,
      });
      expect(await f.repository.signIn(d, at)).toMatchObject({ siteGuideSeen: true });
    });

    it('自己紹介を書き換える。最近の興味の日時は、興味が変わったときだけ新しくし、空にすると消える', async () => {
      const f = await create();
      const d = newEmail();
      const user = await f.repository.signIn(d, at);
      const later = (days: number) => new Date(at.getTime() + days * 86_400_000);
      const save = async (
        introduction: { affiliation: string; bio: string; interests: string[] },
        savedAt: Date,
      ) =>
        (await f.repository.updateProfile(user.id, { introduction: { ...introduction, savedAt } }))
          ?.introduction;
      const first = { affiliation: '開発部', bio: 'DB の係', interests: ['ベクトル検索', '菓子'] };
      expect(await save(first, at)).toEqual({ ...first, interestsUpdatedAt: at });
      const moved = { ...first, affiliation: '基盤部' };
      expect(await save(moved, later(1))).toEqual({ ...moved, interestsUpdatedAt: at });
      const changed = { ...moved, interests: ['菓子'] };
      expect(await save(changed, later(2))).toEqual({ ...changed, interestsUpdatedAt: later(2) });
      // ほかの設定を変えても、自己紹介はそのまま
      await f.repository.updateProfile(user.id, { editorMode: 'live' });
      expect((await f.repository.signIn(d, at)).introduction).toEqual({
        ...changed,
        interestsUpdatedAt: later(2),
      });
      const empty = { affiliation: '', bio: '', interests: [] };
      expect(await save(empty, later(3))).toEqual({ ...empty, interestsUpdatedAt: null });
    });

    it('「まず読んでほしいノート」を選んだ順に覚え、ほかの設定を変えても残す', async () => {
      const f = await create();
      const d = newEmail();
      const user = await f.repository.signIn(d, at);
      const ids = ['0190d000-0000-7000-8000-000000000002', '0190d000-0000-7000-8000-000000000001'];
      expect(await f.repository.updateProfile(user.id, { pickedNoteIds: ids })).toMatchObject({
        pickedNoteIds: ids,
      });
      await f.repository.updateProfile(user.id, { editorMode: 'live' });
      expect(await f.repository.findById(user.id)).toMatchObject({ pickedNoteIds: ids });
      const results = await Promise.all(
        [ids.slice(0, 1), []].map((pickedNoteIds) =>
          f.repository.updateProfile(user.id, { pickedNoteIds, basePickedNoteIds: ids }),
        ),
      );
      const saved = results.filter((result) => result !== null);
      expect(saved).toHaveLength(1);
      expect(await f.repository.findById(user.id)).toEqual(saved[0]);
      expect(await f.repository.updateProfile(user.id, { pickedNoteIds: [] })).toMatchObject({
        pickedNoteIds: [],
      });
    });

    it('いないユーザーの設定を変えると null で、何も作らない', async () => {
      const f = await create();
      const missing = '0190d000-0000-7000-8000-000000000000';
      expect(await f.repository.updateProfile(missing, { displayName: 'x' })).toBeNull();
      expect(await f.repository.findById(missing)).toBeNull();
    });

    it('ユーザー名で探す。大文字と小文字は区別し、いなければ null', async () => {
      const f = await create();
      const user = await f.repository.signIn(newEmail(), at);
      expect(await f.repository.findByHandle(user.handle)).toEqual(user);
      expect(await f.repository.findByHandle(user.handle.toUpperCase())).toBeNull();
      expect(await f.repository.findByHandle('no-such-user')).toBeNull();
    });

    describe('@ユーザー名 で呼ぶ人を探す', () => {
      /** ほかのテストと重ならない名前で始まる人たち。無効な人と承認を待っている人も用意する */
      const people = async (f: UserRepositoryFixture) => {
        const prefix = `call${crypto.randomUUID().slice(0, 8)}`;
        const active = async (suffix: string, displayName: string) => {
          const user = await f.repository.signIn(`${prefix}${suffix}@example.com`, at, {
            displayName,
          });
          return {
            id: user.id,
            handle: user.handle,
            displayName,
            disabled: false,
            affiliation: '',
          };
        };
        const [ito, abe] = [
          await active('-ito', `伊藤 ${prefix}`),
          await active('-abe', `ＡＢＥ ${prefix}`),
        ];
        const retired = `${prefix}-retired`;
        await f.insertUser({
          email: `${retired}@example.com`,
          handle: retired,
          role: 'member',
          disabled: true,
        });
        const waiting = `${prefix}-waiting`;
        await f.repository.signIn(`${waiting}@example.com`, at, { pending: true });
        return { prefix, ito, abe, retired, waiting };
      };

      it('findActiveByHandles は、ユーザー名がそのまま一致する有効な人だけを返す', async () => {
        const f = await create();
        const { ito, abe, retired, waiting } = await people(f);
        const handles = [ito, abe].map((p) => p.handle);
        const found = await f.repository.findActiveByHandles([
          ...handles,
          retired,
          waiting,
          'no-such-user',
        ]);
        expect(found.toSorted((a, b) => (a.handle < b.handle ? -1 : 1))).toEqual([
          { userId: abe.id, handle: abe.handle, displayName: abe.displayName },
          { userId: ito.id, handle: ito.handle, displayName: ito.displayName },
        ]);
        expect(await f.repository.findActiveByHandles([ito.handle.toUpperCase()])).toEqual([]);
        expect(await f.repository.findActiveByHandles([])).toEqual([]);
      });

      it('findByHandles は、ユーザー名がそのまま一致する人を、無効になった人も含めて返す', async () => {
        const f = await create();
        const { ito, abe, retired } = await people(f);
        const asked = [ito.handle, abe.handle, retired, ito.handle, 'no-such-user'];
        const found = await f.repository.findByHandles(asked);
        expect(new Map(found.map((p) => [p.handle, [p.id, p.displayName, p.disabled]]))).toEqual(
          new Map([
            [ito.handle, [ito.id, ito.displayName, false]],
            [abe.handle, [abe.id, abe.displayName, false]],
            [retired, [expect.any(String), expect.any(String), true]],
          ]),
        );
        expect(found).toHaveLength(3);
        expect(await f.repository.findByHandles([ito.handle.toUpperCase()])).toEqual([]);
        expect(await f.repository.findByHandles([])).toEqual([]);
      });

      it('findActiveByHandles は、名前がいくつあっても探せる', async () => {
        const f = await create();
        const { ito } = await people(f);
        const many = Array.from({ length: 70_000 }, (_, i) => `nobody-${i}`);
        expect(await f.repository.findActiveByHandles([...many, ito.handle])).toEqual([
          { userId: ito.id, handle: ito.handle, displayName: ito.displayName },
        ]);
      });

      it('searchActive は、表示名かユーザー名に text を含む有効な人を、text で始まる人を先に、ユーザー名の順で返す', async () => {
        const f = await create();
        const { prefix, ito, abe } = await people(f);
        const search = (text: string, over: { excludeId?: string; limit?: number } = {}) =>
          f.repository.searchActive({ text, excludeId: crypto.randomUUID(), limit: 10, ...over });
        // どちらもユーザー名が text で始まる
        expect(await search(prefix)).toEqual([abe, ito]);
        expect(await search(prefix, { limit: 1 })).toEqual([abe]);
        expect(await search(prefix, { excludeId: abe.id })).toEqual([ito]);
        // 表示名は全角と半角、英字の大文字と小文字をそろえて比べる
        expect(await search(`abe ${prefix}`)).toEqual([abe]);
        // 「伊藤 …」は途中に含み、ユーザー名が「 」で始まる人はいない
        expect(await search(` ${prefix}`)).toEqual([abe, ito]);
        // % と _ は、そのままの文字として探す
        expect(await search(`${prefix}%`)).toEqual([]);
        expect(await search(`${prefix}_ito`)).toEqual([]);
      });

      it('候補は姓名の間の空白を問わず、同姓同名でも所属で見分けられる', async () => {
        const { repository: users } = await create();
        const viewer = { kind: 'session', userId: crypto.randomUUID(), role: 'member' } as const;
        const search = (q: string) => listMentionCandidates({ users }, viewer, { q, limit: 3 });
        const add = async (handle: string, displayName: string, affiliation: string) => {
          const { id } = await users.signIn(`${handle}@example.com`, at, { displayName });
          await users.updateProfile(id, {
            introduction: { affiliation, bio: '自己紹介', interests: [], savedAt: at },
          });
          return { id, handle, displayName, disabled: false, affiliation };
        };
        await add('a-tanaka', '旧姓 田中彩香', '');
        const compact = await add('b-tanaka', '田中彩香', '');
        const narrow = await add('c-tanaka', '田中 彩香', '営業部');
        const wide = await add('d-tanaka', '田中　彩香', '開発部');
        for (const q of ['田中彩香', '田中 彩香', '田中　彩香']) {
          expect(await search(q)).toEqual([compact, narrow, wide]);
        }
        expect(await search('@c-tanaka')).toEqual([narrow]);
        expect(await search('c-tana ka')).toEqual([]);
      });

      it('searchActive は、text で始まる人を、途中に含む人より先に返す', async () => {
        const f = await create();
        const word = `w${crypto.randomUUID().slice(0, 8)}`;
        const named = async (handle: string, displayName: string) =>
          (await f.repository.signIn(`${handle}@example.com`, at, { displayName })).handle;
        await named(`a-${word}`, 'あ');
        await named(`b-${word}`, `${word} が表示名の頭`);
        await named(`${word}-c`, 'う');
        const found = await f.repository.searchActive({
          text: word,
          excludeId: crypto.randomUUID(),
          limit: 10,
        });
        expect(found.map((p) => p.handle)).toEqual([`b-${word}`, `${word}-c`, `a-${word}`]);
      });

      it('searchActive は、text と同じ人を、text で始まる人より先に返す', async () => {
        const { repository } = await create();
        const word = `w${crypto.randomUUID().slice(0, 8)}`;
        const named = async (handle: string, displayName: string) =>
          (await repository.signIn(`${handle}@example.com`, at, { displayName })).handle;
        await named(`${word}-a`, 'あ');
        await named(`z-${word}`, `${word.slice(0, 4)} ${word.slice(4)}`);
        await named(word, 'い');
        await named(`${word}-b`, 'う');
        const search = async (limit: number) =>
          (
            await repository.searchActive({ text: word, excludeId: crypto.randomUUID(), limit })
          ).map((p) => p.handle);
        expect(await search(10)).toEqual([word, `z-${word}`, `${word}-a`, `${word}-b`]);
        expect(await search(2)).toEqual([word, `z-${word}`]);
      });

      it('searchActive は、text が空なら全員から返す', async () => {
        const f = await create();
        const { ito } = await people(f);
        const everyone = await f.repository.searchActive({
          text: '',
          excludeId: ito.id,
          limit: 100_000,
        });
        const handles = everyone.map((p) => p.handle);
        expect(handles).not.toContain(ito.handle);
        expect(handles).toEqual(handles.toSorted((a, b) => (a < b ? -1 : 1)));
        expect(handles.length).toBeGreaterThan(0);
      });
    });

    it('いないユーザーの ID は null', async () => {
      const f = await create();
      expect(await f.repository.findById('0190d000-0000-7000-8000-000000000000')).toBeNull();
    });

    it('UUID の形でない ID は、いないユーザーとして null', async () => {
      const f = await create();
      expect(await f.repository.findById('abc')).toBeNull();
    });

    it('役割を変えると、変えたユーザーを返し、監査ログに操作した人と対象の名前を添えて残す。同じ役割なら残さない', async () => {
      const f = await create();
      const member = await f.repository.signIn(newEmail(), at);
      const actor = { ...member, role: 'admin' as const };
      await f.repository.setRole(actor.id, 'admin', {
        actorId: null,
        action: 'user.role_changed',
        targetId: actor.id,
        detail: 'admin',
        at,
      });
      const target = await f.repository.signIn(newEmail(), at);
      const audit = {
        actorId: actor.id,
        action: 'user.role_changed' as const,
        targetId: target.id,
        detail: 'admin',
        at,
      };
      expect(await f.repository.setRole(target.id, 'admin', audit)).toEqual({
        ...target,
        role: 'admin',
      });
      expect(await f.repository.setRole(target.id, 'admin', audit)).toEqual({
        ...target,
        role: 'admin',
      });
      expect((await f.repository.findById(target.id))?.role).toBe('admin');
      const logs = (await f.auditLogs.list(null, 100)).filter((l) => l.targetId === target.id);
      const ref = (u: { id: string; handle: string; displayName: string }) => ({
        id: u.id,
        handle: u.handle,
        displayName: u.displayName,
        disabled: false,
      });
      expect(logs).toEqual([
        {
          id: expect.any(String),
          actor: ref(actor),
          action: 'user.role_changed',
          targetId: target.id,
          targetUser: ref(target),
          detail: 'admin',
          at,
        },
      ]);
    });

    it('操作した人が null（設定による変更）の監査ログは actor が null。いないユーザーの役割は変えず、残さない', async () => {
      const f = await create();
      const target = await f.repository.signIn(newEmail(), at);
      const missing = '0190d000-0000-7000-8000-000000000000';
      const audit = { action: 'user.role_changed' as const, detail: 'admin', at };
      await f.repository.setRole(target.id, 'admin', {
        ...audit,
        actorId: null,
        targetId: target.id,
      });
      expect(
        await f.repository.setRole(missing, 'admin', {
          ...audit,
          actorId: null,
          targetId: missing,
        }),
      ).toBeNull();
      // 形の違う ID も「いない」とみなす
      expect(
        await f.repository.setRole('not-a-uuid', 'admin', {
          ...audit,
          actorId: null,
          targetId: 'not-a-uuid',
        }),
      ).toBeNull();
      const logs = await f.auditLogs.list(null, 100);
      expect(logs.find((l) => l.targetId === target.id)?.actor).toBeNull();
      expect(logs.some((l) => l.targetId === missing || l.targetId === 'not-a-uuid')).toBe(false);
    });

    it('操作した人がもう管理者でなければ、役割を変えず、監査ログも残さず actor_not_admin', async () => {
      const f = await create();
      const member = await f.repository.signIn(newEmail(), at);
      const target = await f.repository.signIn(newEmail(), at);
      const audit = {
        actorId: member.id,
        action: 'user.role_changed' as const,
        targetId: target.id,
        detail: 'admin',
        at,
      };
      expect(await f.repository.setRole(target.id, 'admin', audit)).toBe('actor_not_admin');
      expect((await f.repository.findById(target.id))?.role).toBe('member');
      expect((await f.auditLogs.list(null, 100)).some((l) => l.targetId === target.id)).toBe(false);
    });

    const actionsOn = async (f: UserRepositoryFixture, id: string) =>
      (await f.auditLogs.list(null, 100)).filter((l) => l.targetId === id).map((l) => l.action);

    describe('無効化', () => {
      const audit = (actorId: string | null, targetId: string, disabled: boolean) => ({
        actorId,
        action: disabled ? ('user.disabled' as const) : ('user.enabled' as const),
        targetId,
        detail: null,
        at,
      });
      it('無効にして有効に戻せる。変わったときだけ監査ログに残す', async () => {
        const f = await create();
        const user = await f.repository.signIn(newEmail(), at);
        const set = (disabled: boolean) =>
          f.repository.setDisabled(user.id, disabled, audit(null, user.id, disabled));
        expect(await set(false)).toEqual(user);
        expect(await set(true)).toEqual({ ...user, disabled: true });
        expect(await set(true)).toEqual({ ...user, disabled: true });
        expect(await f.repository.findById(user.id)).toEqual({ ...user, disabled: true });
        expect(await actionsOn(f, user.id)).toEqual(['user.disabled']);
        expect(await set(false)).toEqual(user);
        expect((await actionsOn(f, user.id)).sort()).toEqual(['user.disabled', 'user.enabled']);
      });

      it('有効に戻すと、その人のセッションだけを消す。無効にするときと、変わらないときは消さない', async () => {
        const f = await create();
        const [user, other] = [
          await f.repository.signIn(newEmail(), at),
          await f.repository.signIn(newEmail(), at),
        ];
        const signedIn = (userId: string) =>
          newSession(f.sessions, {
            userId,
            createdAt: at,
            expiresAt: new Date(at.getTime() + 7 * 86_400_000),
          });
        const secrets = [await signedIn(user.id), await signedIn(user.id)];
        const others = await signedIn(other.id);
        const set = async (disabled: boolean) => {
          await f.repository.setDisabled(user.id, disabled, audit(null, user.id, disabled));
          return Promise.all(secrets.map(async (s) => (await f.sessions.findBySecret(s)) !== null));
        };
        expect(await set(false)).toEqual([true, true]);
        expect(await set(true)).toEqual([true, true]);
        expect(await set(false)).toEqual([false, false]);
        expect(await f.sessions.findBySecret(others)).not.toBeNull();
      });

      it('承認待ちの人は、有効にはできず、無効にはできる', async () => {
        const f = await create();
        const waiting = await f.repository.signIn(newEmail(), at, { pending: true });
        const set = (disabled: boolean) =>
          f.repository.setDisabled(waiting.id, disabled, audit(null, waiting.id, disabled));
        expect(await set(false)).toEqual(waiting);
        expect(await set(true)).toEqual({ ...waiting, pending: false, disabled: true });
      });

      it('いない人は null', async () => {
        const f = await create();
        for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
          expect(await f.repository.setDisabled(id, true, audit(null, id, true))).toBeNull();
        }
      });

      it('無効にされた管理者は、役割も無効も変えられず、承認も却下もできず actor_not_admin で、監査ログも残さない', async () => {
        const f = await create();
        const email = newEmail();
        const actor = await f.insertUser({
          email,
          handle: email.split('@')[0] ?? '',
          role: 'admin',
          disabled: true,
        });
        const target = await f.repository.signIn(newEmail(), at);
        expect(await f.repository.setDisabled(target.id, true, audit(actor, target.id, true))).toBe(
          'actor_not_admin',
        );
        expect(
          await f.repository.setRole(target.id, 'admin', {
            ...audit(actor, target.id, true),
            action: 'user.role_changed',
          }),
        ).toBe('actor_not_admin');
        expect(await f.repository.findById(target.id)).toEqual(target);
        expect(await actionsOn(f, target.id)).toEqual([]);
        const waiting = await f.repository.signIn(newEmail(), at, { pending: true });
        for (const settle of ['approve', 'reject'] as const) {
          expect(await f.repository[settle](waiting.id, audit(actor, waiting.id, true))).toBe(
            'actor_not_admin',
          );
        }
        expect(await f.repository.findById(waiting.id)).toEqual(waiting);
      });
    });

    describe('ログインとトークンの一括失効', () => {
      const later = new Date(at.getTime() + 60_000);
      const expiresAt = new Date(at.getTime() + 7 * 86_400_000);
      const audit = (actorId: string | null, targetId: string) => ({
        actorId,
        action: 'user.access_revoked' as const,
        targetId,
        detail: null,
        at: later,
      });
      const createToken = async (f: UserRepositoryFixture, userId: string, session: string) => {
        const token = { userId, name: 'テスト', scopes: [], createdAt: at, expiresAt: null };
        const created = await f.tokens.create(token, session);
        if (created === null) throw new Error('セッションがあるのに作れない');
        return created;
      };
      /** その人のログインの手段をひととおり作り、いま使えるものの名前を答える関数を返す */
      const issueAll = async (f: UserRepositoryFixture, userId: string, email: string) => {
        const session = await newSession(f.sessions, {
          accessGeneration: await f.repository.accessGeneration(email),
          userId,
          createdAt: at,
          expiresAt,
        });
        const token = await createToken(f, userId, session);
        const upload = await f.tokens.createUploadSecret(token.id, expiresAt);
        const download = await f.tokens.createDownloadSecret(token.id, '/files/f-1/a', expiresAt);
        const { challenge } = await f.loginCodes.issue(email, expiresAt);
        const link = await f.loginCodes.issueLink(email, expiresAt);
        const unrevoked = (found: { revokedAt: Date | null } | null) => found?.revokedAt === null;
        return async () => {
          const usable = {
            session: (await f.sessions.findBySecret(session)) !== null,
            token: unrevoked(await f.tokens.findBySecret(token.secret)),
            upload: unrevoked(await f.tokens.findByUploadSecret(upload, later)),
            download: unrevoked(
              (await f.tokens.findByDownloadSecret(download, later))?.token ?? null,
            ),
            code: (await f.loginCodes.find(challenge, later)) !== null,
            link: (await f.loginCodes.consumeLink(link, later)) !== null,
          };
          return Object.entries(usable).flatMap(([kind, ok]) => (ok ? [kind] : []));
        };
      };
      const ALL = ['session', 'token', 'upload', 'download', 'code', 'link'];

      it.each([
        ['有効な人', false],
        ['無効の人を、あとで有効に戻しても、', true],
      ])(
        '%s前のものは 1 つも使えず、新しく作ったものは使える。ほかの人のものは変えない',
        async (_, disabled) => {
          const f = await create();
          const user = await f.repository.signIn(newEmail(), at);
          const other = await f.repository.signIn(newEmail(), at);
          const before = await issueAll(f, user.id, user.email);
          const others = await issueAll(f, other.id, other.email);
          const setDisabled = (to: boolean) =>
            f.repository.setDisabled(user.id, to, {
              ...audit(null, user.id),
              action: 'user.enabled',
            });
          await setDisabled(disabled);
          expect(await f.repository.revokeAccess(user.id, audit(null, user.id))).toEqual({
            ...user,
            disabled,
          });
          await setDisabled(false);
          expect(await before()).toEqual([]);
          expect(await (await issueAll(f, user.id, user.email))()).toEqual(ALL);
          expect(await others()).toEqual(ALL);
        },
      );

      it('呼ぶたびに失効の回数が増え、前の回数で確かめた人は、セッションを作れず SSO も紐付けられない', async () => {
        const f = await create();
        const user = await f.repository.signIn(newEmail(), at);
        const sso = newSso();
        const session = { userId: user.id, createdAt: at, expiresAt, confirmedAt: null };
        for (const before of [0, 1]) {
          expect(await f.repository.accessGeneration(user.email)).toBe(before);
          await f.repository.revokeAccess(user.id, audit(null, user.id));
          expect(await f.sessions.create({ ...session, accessGeneration: before })).toBeNull();
          await expect(
            f.repository.signIn(user.email, at, { sso, linkConfirmedAt: before }),
          ).rejects.toThrow(SsoLinkUnconfirmedError);
        }
        expect(await f.sessions.create({ ...session, accessGeneration: 2 })).not.toBeNull();
        expect(await f.repository.accessGeneration(newEmail())).toBe(0);
      });

      it.each([
        ['メールのコード', false],
        ['SSO', true],
      ])(
        '%sで作った人は、作ったときの手段だけを残し、あとから紐付けた SSO を外す。最終ログインは変えない',
        async (_, bySso) => {
          const f = await create();
          const [first, ...later] = [newSso(), newSso(), newSso()];
          const user = await f.repository.signIn(newEmail(), at, bySso ? { sso: first } : {});
          // SSO で作った人のメールのコードは、その人のアドレスでしか使えないので、失効のあとも使える
          await f.repository.signIn(user.email, at);
          const last = new Date(at.getTime() + 60_000);
          for (const sso of later) {
            await f.repository.signIn(user.email, last, { sso, linkConfirmedAt: 0 });
          }
          const other = await f.repository.signIn(newEmail(), at);
          const others = newSso();
          await f.repository.signIn(other.email, at, { sso: others, linkConfirmedAt: 0 });

          await f.repository.revokeAccess(user.id, audit(null, user.id));
          for (const sso of later) expect(await f.repository.findBySsoIdentity(sso)).toBeNull();
          expect((await f.repository.findBySsoIdentity(first as SsoIdentity))?.id).toBe(
            bySso ? user.id : undefined,
          );
          expect((await f.repository.findBySsoIdentity(others))?.id).toBe(other.id);
          const query = { text: user.handle, filter: null, after: null, limit: 10 };
          const listed = (await f.repository.list(query)).find((u) => u.id === user.id);
          expect(listed?.lastLoginAt).toEqual(last);
        },
      );

      it('呼ぶたびに監査ログに残す。先に失効したトークンの日時は変えない', async () => {
        const f = await create();
        const user = await f.repository.signIn(newEmail(), at);
        const session = await newSession(f.sessions, {
          userId: user.id,
          createdAt: at,
          expiresAt,
        });
        const { id } = await createToken(f, user.id, session);
        await f.tokens.revoke(user.id, id, at);
        for (let i = 0; i < 2; i++) {
          await f.repository.revokeAccess(user.id, audit(null, user.id));
        }
        expect((await f.tokens.listRevoked(user.id, at)).map((t) => t.revokedAt)).toEqual([at]);
        expect(await actionsOn(f, user.id)).toEqual(['user.access_revoked', 'user.access_revoked']);
      });

      it('いない人は null。管理者でない人は actor_not_admin で、何も失効させない', async () => {
        const f = await create();
        for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
          expect(await f.repository.revokeAccess(id, audit(null, id))).toBeNull();
        }
        const user = await f.repository.signIn(newEmail(), at);
        const member = await f.repository.signIn(newEmail(), at);
        const usable = await issueAll(f, user.id, user.email);
        expect(await f.repository.revokeAccess(user.id, audit(member.id, user.id))).toBe(
          'actor_not_admin',
        );
        expect(await usable()).toEqual(ALL);
      });
    });

    describe('アイコン', () => {
      const later = new Date(at.getTime() + 60_000);
      /** 予約した新しいアイコンの ID */
      const reserved = async (f: UserRepositoryFixture) => {
        const avatarId = crypto.randomUUID();
        await f.cleanups.reserve(avatarStorageKey(avatarId), later);
        return avatarId;
      };

      it('ID は初めは null。setAvatar で替えると findById に出て、前の画像を at の期限で予約する', async () => {
        const f = await create();
        const user = await f.repository.signIn(newEmail(), at);
        expect(user.avatarId).toBeNull();
        const [first, second] = [await reserved(f), await reserved(f)];
        const claim = (now: Date) => f.cleanups.claimDue(now, new Date(now.getTime() + 1));

        expect(await f.repository.setAvatar(user.id, first, at, null)).toBe(true);
        expect((await f.repository.findById(user.id))?.avatarId).toBe(first);
        expect(await claim(at)).toBeNull();
        expect(await f.repository.setAvatar(user.id, second, at, first)).toBe(true);
        expect((await f.repository.findById(user.id))?.avatarId).toBe(second);
        expect(await claim(at)).toBe(avatarStorageKey(first));
        await f.cleanups.release(avatarStorageKey(first));
        expect(await f.repository.setAvatar(user.id, null, at, second)).toBe(true);
        expect((await f.repository.findById(user.id))?.avatarId).toBeNull();
        expect(await claim(at)).toBe(avatarStorageKey(second));
        await f.cleanups.release(avatarStorageKey(second));
        // 登録した画像の、置く前の予約は残っていない
        expect(await claim(later)).toBeNull();
      });

      it('同じ画像に対する置き換えと削除のうち片方だけが確定し、予約も一致する', async () => {
        const f = await create();
        const user = await f.repository.signIn(newEmail(), at);
        const old = await reserved(f);
        const next = await reserved(f);
        await f.repository.setAvatar(user.id, old, at, null);
        const [put, remove] = await Promise.all([
          f.repository.setAvatar(user.id, next, at, old),
          f.repository.setAvatar(user.id, null, at, old),
        ]);
        expect([put, remove]).toEqual(put === true ? [true, 'conflict'] : ['conflict', true]);
        expect((await f.repository.findById(user.id))?.avatarId).toBe(put === true ? next : null);
        expect(await f.cleanups.claimDue(at, later)).toBe(avatarStorageKey(old));
        await f.cleanups.release(avatarStorageKey(old));
        expect(await f.cleanups.claimDue(later, new Date(later.getTime() + 1))).toBe(
          put === true ? null : avatarStorageKey(next),
        );
      });

      it('予約がないか、回収が始まっていれば、替えず、前の画像も予約せず false。いない人も false', async () => {
        const f = await create();
        const user = await f.repository.signIn(newEmail(), at);
        const current = await reserved(f);
        await f.repository.setAvatar(user.id, current, at, null);

        expect(await f.repository.setAvatar(user.id, crypto.randomUUID(), at, current)).toBe(false);
        const collected = await reserved(f);
        const claim = () => f.cleanups.claimDue(later, new Date(later.getTime() + 1));
        expect(await claim()).toBe(avatarStorageKey(collected));
        expect(await f.repository.setAvatar(user.id, collected, at, current)).toBe(false);
        expect((await f.repository.findById(user.id))?.avatarId).toBe(current);
        expect(await claim()).toBeNull();

        const unused = await reserved(f);
        expect(await f.repository.setAvatar(crypto.randomUUID(), unused, at, null)).toBe(false);
        expect(await claim()).toBe(avatarStorageKey(unused));
      });

      it('画像の保存先のキーを使う人がいるかを答える', async () => {
        const f = await create();
        const user = await f.repository.signIn(newEmail(), at);
        const avatarId = await reserved(f);
        expect(await f.repository.usesStorageKey(avatarStorageKey(avatarId))).toBe(false);
        await f.repository.setAvatar(user.id, avatarId, at, null);
        expect(await f.repository.usesStorageKey(avatarStorageKey(avatarId))).toBe(true);
        expect(await f.repository.usesStorageKey(`attachments/${avatarId}`)).toBe(false);
      });
    });

    it('全体設定は保存するまで null。update で書くと言い換えの辞書の組の順まで読め、監査ログ（対象なし）も同じく残る。base がいまの設定と違えば何も書かず false', async () => {
      const f = await create();
      expect(await f.siteSettings.get()).toBeNull();
      const audit = {
        actorId: null,
        action: 'settings.changed' as const,
        targetId: null,
        at,
      };
      const zero = ['先頭の0が消える', '先頭ゼロが落ちる'];
      const first = {
        defaultEditorMode: 'source' as const,
        searchParaphrases: [zero],
        fileMaxMib: 100,
        uploadQuotaGib: null,
        showProfileEmail: false,
        linkCards: true,
        linkCardExcludedHosts: [],
        timeZone: 'Asia/Tokyo',
      };
      expect(await f.siteSettings.update(first, first, { ...audit, detail: 'x' })).toBe(false);
      expect(await f.siteSettings.get()).toBeNull();
      expect(await f.siteSettings.update(first, null, { ...audit, detail: 'a' })).toBe(true);
      expect(await f.siteSettings.get()).toEqual(first);
      const login = ['ログイン', 'サインイン', 'ログオン'];
      const second = {
        defaultEditorMode: 'live' as const,
        searchParaphrases: [login, zero],
        fileMaxMib: 250,
        uploadQuotaGib: 20,
        showProfileEmail: true,
        linkCards: false,
        linkCardExcludedHosts: ['b.example', 'a.example'],
        timeZone: 'America/New_York',
      };
      expect(await f.siteSettings.update(second, first, { ...audit, detail: 'b' })).toBe(true);
      expect(await f.siteSettings.get()).toEqual(second);
      for (const stale of [
        null,
        first,
        { ...second, defaultEditorMode: 'source' as const },
        { ...second, searchParaphrases: [zero, login] },
        { ...second, fileMaxMib: 100 },
        { ...second, showProfileEmail: false },
        { ...second, uploadQuotaGib: 10 },
        { ...second, uploadQuotaGib: null },
        { ...second, linkCards: true },
        { ...second, timeZone: 'Asia/Tokyo' },
        { ...second, linkCardExcludedHosts: ['a.example', 'b.example'] },
      ]) {
        expect(await f.siteSettings.update(first, stale, { ...audit, detail: 'x' })).toBe(false);
      }
      expect(await f.siteSettings.get()).toEqual(second);
      const logs = (await f.auditLogs.list(null, 100)).filter(
        (l) => l.action === 'settings.changed',
      );
      expect(logs.map((l) => [l.targetId, l.targetUser, l.detail]).sort()).toEqual([
        [null, null, 'a'],
        [null, null, 'b'],
      ]);
    });

    it('add で書いた監査ログも読める。対象がユーザーでなければ targetUser は null', async () => {
      const f = await create();
      const actor = await f.repository.signIn(newEmail(), at);
      const noteId = '0190d000-0000-7000-8000-0000000000aa';
      await f.auditLogs.add({
        actorId: actor.id,
        action: 'note.read_by_admin',
        targetId: noteId,
        detail: null,
        at,
      });
      const logs = (await f.auditLogs.list(null, 100)).filter((l) => l.targetId === noteId);
      expect(logs).toEqual([
        {
          id: expect.any(String),
          actor: {
            id: actor.id,
            handle: actor.handle,
            displayName: actor.displayName,
            disabled: false,
          },
          action: 'note.read_by_admin',
          targetId: noteId,
          targetUser: null,
          detail: null,
          at,
        },
      ]);
    });

    it('監査ログの件数を区切る前に、移管元・移管先・種別・期間で絞る', async () => {
      const f = await create();
      const from = await f.repository.signIn(newEmail(), at);
      const to = await f.repository.signIn(newEmail(), at);
      const entry = {
        actorId: null,
        action: 'user.notes_transferred' as const,
        targetId: from.id,
        detail: JSON.stringify({ to: to.handle, count: 1 }),
        at,
      };
      await f.auditLogs.add(entry);
      const until = new Date(at.getTime() + 1);
      await f.auditLogs.add({ ...entry, at: until });
      await f.auditLogs.add({ ...entry, action: 'user.disabled', detail: null, at: until });
      for (const handle of [from.handle, to.handle]) {
        const found = await f.auditLogs.list(null, 1, {
          handle,
          action: entry.action,
          from: at,
          until,
        });
        expect(found).toMatchObject([{ at, action: entry.action, targetId: from.id }]);
      }
      expect(
        await f.auditLogs.list(null, 1, { handle: to.handle, action: 'user.disabled' }),
      ).toEqual([]);
      expect(
        await f.auditLogs.list(null, 1, { handle: to.handle, from: new Date(until.getTime() + 1) }),
      ).toEqual([]);
    });

    it('監査ログは新しい順（同じ日時なら ID の大きい順）で、before より前から limit 件ずつ読める', async () => {
      const f = await create();
      const target = await f.repository.signIn(newEmail(), at);
      const times = [0, 1, 1, 2].map((m) => new Date(at.getTime() + m * 60_000));
      for (const [i, time] of times.entries()) {
        await f.repository.setRole(target.id, i % 2 === 0 ? 'admin' : 'member', {
          actorId: null,
          action: 'user.role_changed',
          targetId: target.id,
          detail: null,
          at: time,
        });
      }
      const mine = async (before: { at: Date; id: string } | null, limit: number) =>
        (await f.auditLogs.list(before, limit)).filter((l) => l.targetId === target.id);
      const all = await mine(null, 1000);
      expect(all.map((l) => l.at)).toEqual([times[3], times[2], times[1], times[0]]);
      expect((all[1]?.id ?? '') > (all[2]?.id ?? '')).toBe(true);
      const second = all[1];
      if (second === undefined) throw new Error('2 件目がない');
      expect((await mine({ at: second.at, id: second.id }, 1000)).map((l) => l.id)).toEqual(
        all.slice(2).map((l) => l.id),
      );
    });

    /** 一覧を絞らない条件 */
    const everyone = { text: '', filter: null, after: null, limit: 10_000 };

    it('一覧はユーザー名の順に after より後ろを limit 件まで返し、無効な人と最終ログインも含める', async () => {
      const f = await create();
      const prefix = `list-${crypto.randomUUID().slice(0, 8)}`;
      const a = await f.repository.signIn(`${prefix}-a@example.com`, at);
      const bId = await f.insertUser({
        email: `${prefix}-b@example.com`,
        handle: `${prefix}-b`,
        role: 'admin',
        disabled: true,
      });
      const listed = await f.repository.list({ ...everyone, text: prefix });
      expect(listed).toEqual([
        {
          id: a.id,
          handle: a.handle,
          displayName: a.displayName,
          email: a.email,
          disabled: false,
          pending: false,
          role: 'member',
          lastLoginAt: at,
        },
        {
          id: bId,
          handle: `${prefix}-b`,
          displayName: expect.any(String),
          email: `${prefix}-b@example.com`,
          disabled: true,
          pending: false,
          role: 'admin',
          lastLoginAt: null,
        },
      ]);
      const after = await f.repository.list({
        ...everyone,
        after: { handle: a.handle, pending: false },
        limit: 1,
      });
      expect(after.map((u) => u.id)).toEqual([bId]);
    });

    it('一覧は承認待ちの人を先に出し、途中の承認待ちの人からも、承認待ちでない人からも続きを読める', async () => {
      const f = await create();
      const prefix = `order-${crypto.randomUUID().slice(0, 8)}`;
      const signIn = (name: string, pending: boolean) =>
        f.repository.signIn(`${prefix}-${name}@example.com`, at, { pending });
      await signIn('b', false);
      await signIn('z', true);
      await signIn('a', false);
      await signIn('y', true);
      const mine = async (after: AdminUserListQuery['after']) =>
        (await f.repository.list({ ...everyone, text: prefix, after })).map((u) =>
          u.handle.slice(prefix.length + 1),
        );
      expect(await mine(null)).toEqual(['y', 'z', 'a', 'b']);
      expect(await mine({ handle: `${prefix}-y`, pending: true })).toEqual(['z', 'a', 'b']);
      expect(await mine({ handle: `${prefix}-z`, pending: true })).toEqual(['a', 'b']);
      expect(await mine({ handle: `${prefix}-a`, pending: false })).toEqual(['b']);
    });

    it('メンション候補と管理者の一覧は、英字の表記差を吸収し、仮名の濁点は区別する', async () => {
      const { repository: users } = await create();
      const key = crypto.randomUUID().slice(0, 8);
      const viewer = { kind: 'session', userId: crypto.randomUUID(), role: 'member' } as const;
      const person = await users.signIn(`person-${key}@example.com`, at, {
        displayName: `Renée O’Connor ガ${key}`,
      });
      for (const [q, ids] of [
        [`@Renee O'Connor ガ${key}`, [person.id]],
        [`カ${key}`, []],
      ] as const) {
        const mentions = await listMentionCandidates({ users }, viewer, { q, limit: 3 });
        const admins = await users.list({ ...everyone, text: authorSearchText(q) });
        expect(mentions.map((u) => u.id)).toEqual(ids);
        expect(admins.map((u) => u.id)).toEqual(ids);
      }
    });

    it('一覧は、表示名・ユーザー名・メールアドレスのどれかに文字を含む人に絞れる。% と _ もただの文字として比べる', async () => {
      const f = await create();
      const key = crypto.randomUUID().slice(0, 8);
      const byEmail = await f.repository.signIn(`mail_${key}@example.com`, at);
      await f.repository.updateProfile(byEmail.id, { displayName: `ＴＡＲＯ ${key}` });
      await f.repository.signIn(`other-${key}@example.com`, at);
      const found = async (text: string) =>
        (await f.repository.list({ ...everyone, text })).map((u) => u.handle);
      expect(await found(`taro ${key}`)).toEqual([byEmail.handle]);
      expect(await found(`mail_${key}@example`)).toEqual([byEmail.handle]);
      expect(await found(`%_${key}`)).toEqual([]);
    });

    it('一覧は、承認待ち・無効・管理者に絞れ、文字と合わせて絞れる', async () => {
      const f = await create();
      const prefix = `filter-${crypto.randomUUID().slice(0, 8)}`;
      const insert = (name: string, role: UserRole, disabled: boolean) =>
        f.insertUser({
          email: `${prefix}-${name}@example.com`,
          handle: `${prefix}-${name}`,
          role,
          disabled,
        });
      await insert('admin', 'admin', false);
      await insert('left', 'member', true);
      await insert('member', 'member', false);
      await f.repository.signIn(`${prefix}-new@example.com`, at, { pending: true });
      const listed = async (filter: AdminUserListQuery['filter']) =>
        (await f.repository.list({ ...everyone, text: prefix, filter })).map((u) =>
          u.handle.slice(prefix.length + 1),
        );
      expect(await listed(null)).toEqual(['new', 'admin', 'left', 'member']);
      expect(await listed('pending')).toEqual(['new']);
      expect(await listed('disabled')).toEqual(['left']);
      expect(await listed('admin')).toEqual(['admin']);
    });
  });
}
