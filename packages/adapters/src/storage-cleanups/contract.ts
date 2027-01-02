import {
  type AttachmentRepository,
  avatarStorageKey,
  cleanUpStorage,
  type LinkCardRepository,
  linkCardImageKey,
  readAttachment,
  readAvatar,
  removeAvatar,
  type SessionViewer,
  type Stoppable,
  type StorageCleanupRepository,
  setAvatar,
  type UserRepository,
  uploadAttachment,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { MemoryCommentRepository } from '../comments/memory.js';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { MemoryNoteRepository } from '../notes/memory.js';
import { MemorySettingGroupRepository } from '../setting-groups/memory.js';
import { MemoryObjectStorage } from '../storage/memory.js';
import { wholeFile } from '../testing/whole-file.js';
import { MemoryUserRepository } from '../users/memory.js';

/** 共通テストに渡すもの。create はテストごとに呼び、予約のない状態で返す */
export interface StorageCleanupFixture {
  cleanups: StorageCleanupRepository;
  /** cleanups と同じ予約の表に書くもの */
  attachments: AttachmentRepository;
  users: UserRepository;
  linkCards: LinkCardRepository;
}

const MINUTE = 60_000;
const start = new Date('2026-12-21T10:00:00+09:00');
const after = (minutes: number) => new Date(start.getTime() + minutes * MINUTE);

/** 署名・IHDR・IEND だけの PNG */
const png = Uint8Array.from([
  ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  ...[0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...Array(17).fill(0)],
  ...[0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, ...Array(4).fill(0)],
]);
const limits = { image: 1024, file: 1024, total: null };

/**
 * 消してよいかもしれない実体の予約の接続口と、それを使う登録・切替・回収に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeStorageCleanupRepository(
  name: string,
  create: () => Promise<StorageCleanupFixture>,
) {
  describe(`StorageCleanupRepository: ${name}`, () => {
    it('期限の来た予約を、期限の古い順に 1 件ずつ渡す。期限の前の予約は渡さない', async () => {
      const { cleanups } = await create();
      await cleanups.reserve('attachments/later', after(2));
      await cleanups.reserve('attachments/sooner', after(1));
      await cleanups.reserve('attachments/future', after(4));

      expect(await cleanups.claimDue(after(0), after(10))).toBeNull();
      expect(await cleanups.claimDue(after(3), after(10))).toBe('attachments/sooner');
      expect(await cleanups.claimDue(after(3), after(10))).toBe('attachments/later');
      expect(await cleanups.claimDue(after(3), after(10))).toBeNull();
    });

    it('渡した予約は、release するまで retryAt にまた渡す', async () => {
      const { cleanups } = await create();
      await cleanups.reserve('attachments/a', after(0));

      expect(await cleanups.claimDue(after(0), after(5))).toBe('attachments/a');
      expect(await cleanups.claimDue(after(4), after(9))).toBeNull();
      expect(await cleanups.claimDue(after(5), after(10))).toBe('attachments/a');
      await cleanups.release('attachments/a');
      expect(await cleanups.claimDue(after(60), after(70))).toBeNull();
    });

    it('渡したあとに予約し直したら、release しても残る', async () => {
      const { cleanups } = await create();
      await cleanups.reserve('attachments/a', after(0));
      await cleanups.claimDue(after(0), after(5));
      await cleanups.reserve('attachments/a', after(1));
      await cleanups.release('attachments/a');
      expect(await cleanups.claimDue(after(1), after(5))).toBe('attachments/a');
    });

    it('同時に呼んでも、同じ予約を 2 つの呼び出しに渡さない', async () => {
      const { cleanups } = await create();
      await cleanups.reserve('attachments/a', after(0));
      const claimed = await Promise.all([
        cleanups.claimDue(after(0), after(5)),
        cleanups.claimDue(after(0), after(5)),
      ]);
      expect(claimed.filter((key) => key !== null)).toEqual(['attachments/a']);
    });
  });

  describe(`DB とストレージの片方だけが成功したときの回収: ${name}`, () => {
    async function setup() {
      const f = await create();
      const storage = new MemoryObjectStorage();
      const { id: userId } = await f.users.signIn(`user-${crypto.randomUUID()}@example.com`, start);
      const viewer: SessionViewer = { kind: 'session', userId, role: 'member' };
      let now = start;
      let lastId = '';
      const deps = {
        attachments: f.attachments,
        users: f.users,
        linkCards: f.linkCards,
        storageCleanups: f.cleanups,
        storage,
        notes: new MemoryNoteRepository(new MemoryUserRepository()),
        comments: new MemoryCommentRepository(new MemoryUserRepository()),
        settingGroups: new MemorySettingGroupRepository(new MemoryUserRepository()),
        peerReviews: { listSharing: async () => [], usedAttachmentIds: async () => [] },
        ids: {
          newId: () => {
            lastId = uuidV7Ids.newId();
            return lastId;
          },
        },
        clock: { now: () => now },
      };
      type Deps = typeof deps;
      return {
        deps,
        userId,
        /** 時計を、始めから minutes 分後にする */
        at: (minutes: number) => {
          now = after(minutes);
        },
        /** ids が最後に作った ID。失敗した操作が置いた実体のキーを知るのに使う */
        lastId: () => lastId,
        upload: (overrides: Partial<Deps> = {}) =>
          uploadAttachment(
            { ...deps, ...overrides },
            viewer,
            { filename: 'a.png', bytes: png },
            () => 'ab'.repeat(32),
            limits,
          ),
        setAvatar: async (overrides: Partial<Deps> = {}) =>
          setAvatar(
            { ...deps, ...overrides },
            userId,
            png,
            limits.image,
            (await f.users.findById(userId))?.avatarId ?? null,
          ),
        removeAvatar: async () =>
          removeAvatar(deps, userId, (await f.users.findById(userId))?.avatarId ?? null),
        cleanUp: (overrides: Partial<Deps> & Stoppable = {}) =>
          cleanUpStorage({ ...deps, ...overrides }),
        avatarId: async () => (await f.users.findById(userId))?.avatarId ?? null,
        stored: async (key: string) => (await storage.head(key)) !== null,
        /** 添付の中身。読めなければ null */
        readAttachment: async (id: string) => {
          const found = await readAttachment(deps, viewer, id);
          return found && wholeFile(found.body);
        },
        readAvatar: () => readAvatar(deps, userId),
      };
    }

    /** target のメソッド method だけを fake に差し替えたもの */
    const withFake = <T extends object, K extends keyof T>(target: T, method: K, fake: T[K]): T =>
      new Proxy(target, {
        get: (t, key) => {
          if (key === method) return fake;
          const value = Reflect.get(t, key);
          return typeof value === 'function' ? value.bind(t) : value;
        },
      });
    const lost = new Error('接続が切れた');
    const fail = async () => {
      throw lost;
    };

    it('添付を置いたあとに登録が失敗したら、1 時間後に実体を回収する。それまでは消さない', async () => {
      const s = await setup();
      const attachments = withFake(s.deps.attachments, 'create', fail);
      await expect(s.upload({ attachments })).rejects.toBe(lost);
      const key = `attachments/${s.lastId()}`;
      expect(await s.stored(key)).toBe(true);

      s.at(59);
      expect(await s.cleanUp()).toEqual({ removed: 0, failed: [] });
      expect(await s.stored(key)).toBe(true);
      s.at(60);
      expect(await s.cleanUp()).toEqual({ removed: 1, failed: [] });
      expect(await s.stored(key)).toBe(false);
      s.at(120);
      expect(await s.cleanUp()).toEqual({ removed: 0, failed: [] });
    });

    it.each(['実体を消す前', '予約を消す前', '予約を消した後'])(
      '登録に失敗した添付の回収が%sに止まっても、送り直した添付を残して回収を終える',
      async (when) => {
        const s = await setup();
        const attachments = withFake(s.deps.attachments, 'create', fail);
        await expect(s.upload({ attachments })).rejects.toBe(lost);
        const id = s.lastId();
        const orphan = `attachments/${id}`;
        expect(await s.stored(orphan)).toBe(true);
        expect(await s.deps.attachments.findById(id)).toBeNull();

        const retry = await s.upload();
        if (retry.kind !== 'uploaded') throw new Error('送り直しに失敗した');
        const broken =
          when === '実体を消す前'
            ? { storage: withFake(s.deps.storage, 'delete', fail) }
            : {
                storageCleanups: withFake(s.deps.storageCleanups, 'release', async (key) => {
                  if (when === '予約を消した後') await s.deps.storageCleanups.release(key);
                  throw lost;
                }),
              };
        s.at(60);
        expect(await s.cleanUp(broken)).toEqual({
          removed: 0,
          failed: [{ storageKey: orphan, error: lost }],
        });
        expect(await s.stored(orphan)).toBe(when === '実体を消す前');
        s.at(70);
        expect(await s.cleanUp()).toEqual({
          removed: when === '予約を消した後' ? 0 : 1,
          failed: [],
        });
        expect(await s.stored(orphan)).toBe(false);
        s.at(120);
        expect(await s.cleanUp()).toEqual({ removed: 0, failed: [] });
        expect(await s.readAttachment(retry.attachment.id)).toEqual(png);
      },
    );

    it('アイコンを置いたあとに切替が失敗したら、置いた実体だけを回収し、いまのアイコンは残す', async () => {
      const s = await setup();
      await s.setAvatar();
      const current = await s.avatarId();
      const users = withFake(s.deps.users, 'setAvatar', fail);
      await expect(s.setAvatar({ users })).rejects.toBe(lost);
      const orphan = avatarStorageKey(s.lastId());

      s.at(60);
      expect(await s.cleanUp()).toEqual({ removed: 1, failed: [] });
      expect(await s.stored(orphan)).toBe(false);
      expect(await s.readAvatar()).toMatchObject({ kind: 'image', avatarId: current });
    });

    it('実体を置けなければ登録せず、予約はあとで片付く', async () => {
      const s = await setup();
      const storage = withFake(s.deps.storage, 'put', fail);
      await expect(s.upload({ storage })).rejects.toBe(lost);
      expect(await s.deps.attachments.findById(s.lastId())).toBeNull();
      s.at(60);
      expect((await s.cleanUp()).failed).toEqual([]);
      s.at(120);
      expect(await s.cleanUp()).toEqual({ removed: 0, failed: [] });
    });

    it('登録は確定して応答だけが失われたら、何度回収しても、参照中の添付とアイコンを消さない', async () => {
      const s = await setup();
      const attachments = withFake(s.deps.attachments, 'create', async (attachment) => {
        await s.deps.attachments.create(attachment);
        throw lost;
      });
      await expect(s.upload({ attachments })).rejects.toBe(lost);
      const attachmentId = s.lastId();
      const users = withFake(s.deps.users, 'setAvatar', async (id, avatarId, at, expected) => {
        await s.deps.users.setAvatar(id, avatarId, at, expected);
        throw lost;
      });
      await expect(s.setAvatar({ users })).rejects.toBe(lost);
      const avatarId = s.lastId();

      for (const minutes of [0, 60, 120]) {
        s.at(minutes);
        expect(await s.cleanUp()).toEqual({ removed: 0, failed: [] });
      }
      expect(await s.readAttachment(attachmentId)).toEqual(png);
      expect(await s.readAvatar()).toMatchObject({ kind: 'image', avatarId, body: png });
    });

    it('使っているカードの画像は、置く前の予約が残っていても消さない。使わなくなったら回収する', async () => {
      const s = await setup();
      const { linkCards, storage, storageCleanups } = s.deps;
      const url = `https://${crypto.randomUUID()}.example.com/`;
      const noteId = crypto.randomUUID();
      const imageId = crypto.randomUUID();
      const key = linkCardImageKey(imageId);
      await storage.put(key, png, 'image/png');
      await linkCards.replaceNote(noteId, [url], { now: start, staleBefore: start });
      await storageCleanups.reserve(key, after(60));
      await linkCards.recordRead(
        url,
        {
          title: '題',
          description: null,
          image: { id: imageId, contentType: 'image/png', width: 1, height: 1 },
        },
        { listedAt: start, retry: null },
      );
      await storageCleanups.reserve(key, start);
      expect(await s.cleanUp()).toEqual({ removed: 0, failed: [] });
      expect(await s.stored(key)).toBe(true);

      await linkCards.replaceNote(noteId, [], { now: start, staleBefore: start });
      expect(await s.cleanUp()).toEqual({ removed: 1, failed: [] });
      expect(await s.stored(key)).toBe(false);
    });

    it('競合したら古い画面から送った画像だけを回収し、新しい画像を残す', async () => {
      const s = await setup();
      await s.setAvatar();
      const current = await s.avatarId();
      expect(await setAvatar(s.deps, s.userId, png, limits.image, null)).toEqual({
        kind: 'conflict',
      });
      const rejected = avatarStorageKey(s.lastId());
      expect(await s.stored(rejected)).toBe(true);
      expect(await s.cleanUp()).toEqual({ removed: 1, failed: [] });
      expect(await s.stored(rejected)).toBe(false);
      expect(await s.readAvatar()).toMatchObject({ kind: 'image', avatarId: current, body: png });
    });

    it('前のアイコンは切替の中では消さず、回収で消す。消せなければ次の回に、その画像だけを消し直す', async () => {
      const s = await setup();
      await s.setAvatar();
      const previous = avatarStorageKey((await s.avatarId()) ?? '');
      expect(await s.setAvatar()).toEqual({ kind: 'set' });
      const current = await s.avatarId();
      expect(await s.stored(previous)).toBe(true);

      const storage = withFake(s.deps.storage, 'delete', fail);
      expect(await s.cleanUp({ storage })).toEqual({
        removed: 0,
        failed: [{ storageKey: previous, error: lost }],
      });
      expect(await s.readAvatar()).toMatchObject({ kind: 'image', avatarId: current });

      s.at(10);
      expect(await s.cleanUp()).toEqual({ removed: 1, failed: [] });
      expect(await s.stored(previous)).toBe(false);
      s.at(120);
      expect(await s.cleanUp()).toEqual({ removed: 0, failed: [] });
      expect(await s.readAvatar()).toMatchObject({ kind: 'image', avatarId: current });
    });

    it('アイコンを外したら、その画像を回収する', async () => {
      const s = await setup();
      await s.setAvatar();
      const previous = avatarStorageKey((await s.avatarId()) ?? '');
      await s.removeAvatar();
      expect(await s.readAvatar()).toEqual({ kind: 'none' });
      expect(await s.cleanUp()).toEqual({ removed: 1, failed: [] });
      expect(await s.stored(previous)).toBe(false);
    });

    it('1 件を消せなくても、ほかの実体は同じ回に消す', async () => {
      const s = await setup();
      await s.setAvatar();
      const stuck = avatarStorageKey((await s.avatarId()) ?? '');
      await s.setAvatar();
      s.at(1);
      const removable = avatarStorageKey((await s.avatarId()) ?? '');
      await s.setAvatar();

      const storage = withFake(s.deps.storage, 'delete', async (key) => {
        if (key === stuck) throw lost;
        await s.deps.storage.delete(key);
      });
      expect(await s.cleanUp({ storage })).toEqual({
        removed: 1,
        failed: [{ storageKey: stuck, error: lost }],
      });
      expect(await s.stored(removable)).toBe(false);
    });

    it('止めるよう頼まれたら、残りを次の回に回す', async () => {
      const s = await setup();
      const attachments = withFake(s.deps.attachments, 'create', fail);
      await expect(s.upload({ attachments })).rejects.toBe(lost);
      s.at(60);
      expect(await s.cleanUp({ stopping: AbortSignal.abort() })).toEqual({
        removed: 0,
        failed: [],
      });
      expect(await s.cleanUp()).toEqual({ removed: 1, failed: [] });
    });

    it('実体を消したあと、予約を消す前に止まっても、次の回にやり直して同じ結果になる', async () => {
      const s = await setup();
      await s.setAvatar();
      const previous = avatarStorageKey((await s.avatarId()) ?? '');
      await s.setAvatar();
      const storageCleanups = withFake(s.deps.storageCleanups, 'release', fail);
      expect((await s.cleanUp({ storageCleanups })).failed).toHaveLength(1);
      expect(await s.stored(previous)).toBe(false);

      s.at(10);
      expect((await s.cleanUp()).failed).toEqual([]);
      s.at(20);
      expect(await s.cleanUp()).toEqual({ removed: 0, failed: [] });
      expect(await s.readAvatar()).toMatchObject({ kind: 'image' });
    });

    it('参照中の実体が予約に残っていても、予約だけを消して実体は残す', async () => {
      const s = await setup();
      const uploaded = await s.upload();
      if (uploaded.kind !== 'uploaded') throw new Error('アップロードできなかった');
      await s.setAvatar();
      const avatarKey = avatarStorageKey((await s.avatarId()) ?? '');
      await s.deps.storageCleanups.reserve(uploaded.attachment.storageKey, start);
      await s.deps.storageCleanups.reserve(avatarKey, start);

      expect(await s.cleanUp()).toEqual({ removed: 0, failed: [] });
      expect(await s.stored(uploaded.attachment.storageKey)).toBe(true);
      expect(await s.stored(avatarKey)).toBe(true);
      expect(await s.deps.storageCleanups.claimDue(after(120), after(130))).toBeNull();
    });

    it('回収が先に始まったら、登録も切替もせずに失敗にし、そのあとに置き終えた実体も回収する', async () => {
      const s = await setup();
      await s.setAvatar();
      const current = await s.avatarId();
      // 置き終える前に 1 時間が過ぎ、回収が先に動く
      const storage = withFake(s.deps.storage, 'put', async (key, body, contentType) => {
        s.at(60);
        await s.cleanUp();
        return s.deps.storage.put(key, body, contentType);
      });

      await expect(s.upload({ storage })).rejects.toThrow('間に合');
      const attachmentId = s.lastId();
      expect(await s.deps.attachments.findById(attachmentId)).toBeNull();
      expect((await s.cleanUp()).removed).toBe(1);
      expect(await s.stored(`attachments/${attachmentId}`)).toBe(false);

      s.at(0);
      await expect(s.setAvatar({ storage })).rejects.toThrow('間に合');
      const orphan = avatarStorageKey(s.lastId());
      expect(await s.avatarId()).toBe(current);
      expect((await s.cleanUp()).removed).toBe(1);
      expect(await s.stored(orphan)).toBe(false);
      expect(await s.readAvatar()).toMatchObject({ kind: 'image', avatarId: current });
    });
  });
}
