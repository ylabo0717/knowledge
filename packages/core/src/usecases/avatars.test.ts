import { describe, expect, it } from 'vitest';
import type { ObjectStorage, User, UserRepository } from '../ports/index.js';
import { readAvatar, removeAvatar, setAvatar } from './avatars.js';

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
/** 中身が長さ length の、type の PNG のチャンク（CRC は 0） */
const pngChunk = (type: string, length = 0) => [
  0,
  0,
  0,
  length,
  ...ascii(type),
  ...Array(length + 4).fill(0),
];
/** 署名・IHDR・tEXt（メタデータ）・IEND の PNG */
const png = (withText = false) =>
  Uint8Array.from([
    0x89,
    ...ascii('PNG\r\n\x1a\n'),
    ...pngChunk('IHDR', 13),
    ...(withText ? pngChunk('tEXt', 4) : []),
    ...pngChunk('IEND'),
  ]);

const alice: User = {
  id: 'u-alice',
  handle: 'alice',
  displayName: '佐藤 アリス',
  email: 'alice@example.com',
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
  const objects = new Map<string, { body: Uint8Array; contentType: string }>();
  let user = alice;
  let seq = 0;
  const storage = {
    put: async (key: string, body: Uint8Array, contentType: string) => {
      objects.set(key, { body, contentType });
      return { key, size: body.byteLength, contentType };
    },
    get: async (key: string) => objects.get(key) ?? null,
    head: async () => null,
    delete: async (key: string) => {
      objects.delete(key);
    },
  } as ObjectStorage;
  const users = {
    findById: async (id: string) => (id === user.id ? user : null),
    setAvatar: async (id: string, avatarId: string | null, _at: Date, expected: string | null) => {
      if (user.avatarId !== expected) return 'conflict';
      if (id !== user.id) return false;
      user = { ...user, avatarId };
      return true;
    },
  } as Pick<UserRepository, 'findById' | 'setAvatar'> as UserRepository;
  const deps = {
    users,
    storage,
    storageCleanups: {
      reserve: async () => {},
      claimDue: async () => null,
      release: async () => {},
    },
    ids: { newId: () => `a-${++seq}` },
    clock: { now: () => new Date('2026-12-21T10:00:00+09:00') },
  };
  return { deps, objects, user: () => user };
}

describe('アイコン', () => {
  it('画像を、メタデータを除いて保存し、だれでも読める。替えると新しい画像を読む', async () => {
    const { deps, user } = setup();
    expect(await setAvatar(deps, alice.id, png(true), 1024, null)).toEqual({ kind: 'set' });
    expect(user().avatarId).toBe('a-1');
    expect(await readAvatar(deps, alice.id)).toEqual({
      kind: 'image',
      avatarId: 'a-1',
      body: png(),
      contentType: 'image/png',
    });
    expect(await readAvatar(deps, alice.id, 'a-1')).toEqual({ kind: 'unchanged', avatarId: 'a-1' });

    await setAvatar(deps, alice.id, png(), 1024, 'a-1');
    expect(await readAvatar(deps, alice.id, 'a-1')).toMatchObject({
      kind: 'image',
      avatarId: 'a-2',
    });
  });

  it('外すと、読むと none。上げていない人と、いない人も none', async () => {
    const { deps } = setup();
    expect(await readAvatar(deps, alice.id)).toEqual({ kind: 'none' });
    await setAvatar(deps, alice.id, png(), 1024, null);
    await removeAvatar(deps, alice.id, 'a-1');
    expect(await readAvatar(deps, alice.id)).toEqual({ kind: 'none' });
    expect(await readAvatar(deps, 'u-404')).toEqual({ kind: 'none' });
  });

  it('画像でなければ unsupported_type、上限を超えれば too_large で、何も保存しない', async () => {
    const { deps, objects, user } = setup();
    expect(
      await setAvatar(deps, alice.id, Uint8Array.from(ascii('%PDF-1.7\n')), 1024, null),
    ).toEqual({
      kind: 'unsupported_type',
    });
    expect(await setAvatar(deps, alice.id, png(), 10, null)).toEqual({ kind: 'too_large' });
    expect(objects.size).toBe(0);
    expect(user().avatarId).toBeNull();
  });
});
