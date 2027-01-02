import { detectImageType } from '../domain/attachment.js';
import { stripImageMetadata } from '../domain/image-metadata.js';
import type {
  Clock,
  IdGenerator,
  ObjectStorage,
  StorageCleanupRepository,
  UserRepository,
} from '../ports/index.js';
import { putAndRegister } from './storage-cleanups.js';

/*
 * 人のアイコンの画像（GET /avatars/{ユーザーID}）。画像は本人がマイページで上げる。画面が正方形に切り抜いて小さくしてから送るので、
 * ここでは種類と大きさを確かめ、位置情報などのメタデータを除いて保存するだけにする
 */

/** アイコンの画像の、ストレージの保存先のキー */
export const avatarStorageKey = (avatarId: string) => `avatars/${avatarId}`;

export type SetAvatarResult =
  { kind: 'conflict' } | { kind: 'set' } | { kind: 'too_large' } | { kind: 'unsupported_type' };

/** 自分のアイコンを替える。前の画像は切替と一緒に消す予約をし、あとでジョブ（cleanUpStorage）が消す */
export async function setAvatar(
  deps: {
    users: UserRepository;
    storage: ObjectStorage;
    storageCleanups: StorageCleanupRepository;
    ids: IdGenerator;
    clock: Clock;
  },
  userId: string,
  bytes: Uint8Array,
  maxBytes: number,
  expected: string | null,
): Promise<SetAvatarResult> {
  const contentType = detectImageType(bytes);
  if (contentType === null) return { kind: 'unsupported_type' };
  if (bytes.byteLength > maxBytes) return { kind: 'too_large' };
  const stripped = stripImageMetadata(bytes, contentType);
  if (stripped === null) return { kind: 'unsupported_type' };
  const avatarId = deps.ids.newId();
  const result = await putAndRegister(
    deps,
    { storageKey: avatarStorageKey(avatarId), bytes: stripped, contentType },
    () => deps.users.setAvatar(userId, avatarId, deps.clock.now(), expected),
  );
  return { kind: result === 'conflict' ? 'conflict' : 'set' };
}

/** 自分のアイコンを外す（頭文字のアイコンに戻る）。画像は替えたときと同じく、あとでジョブが消す */
export async function removeAvatar(
  deps: { users: UserRepository; clock: Clock },
  userId: string,
  expected: string | null,
) {
  return deps.users.setAvatar(userId, null, deps.clock.now(), expected);
}

export type AvatarRead =
  | { kind: 'none' }
  | { kind: 'unchanged'; avatarId: string }
  | { kind: 'image'; avatarId: string; body: Uint8Array; contentType: string };

/**
 * userId の人のアイコンの画像。上げていなければ none。ログインした人なら誰でも読める（名前と同じく、利用者どうしに見せるもの）。
 * 画像は替えるたびに avatarId が変わるので、読む側が持っている avatarId（cached）と同じなら、ストレージを読まずに unchanged を返す
 */
export async function readAvatar(
  deps: { users: UserRepository; storage: ObjectStorage },
  userId: string,
  cached: string | null = null,
): Promise<AvatarRead> {
  const user = await deps.users.findById(userId);
  const avatarId = user?.avatarId ?? null;
  if (avatarId === null) return { kind: 'none' };
  if (avatarId === cached) return { kind: 'unchanged', avatarId };
  const image = await deps.storage.get(avatarStorageKey(avatarId));
  return image === null ? { kind: 'none' } : { kind: 'image', avatarId, ...image };
}
