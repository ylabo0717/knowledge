import { browserApi } from './api';
import type { FollowChoice, FollowTarget } from './follows';

/** target の choice をする（on）・やめるを送り、API が返した状態を返す */
export async function sendFollow(
  target: FollowTarget,
  choice: FollowChoice,
  on: boolean,
): Promise<boolean> {
  if (target.kind === 'author') {
    const { handle } = target;
    const { users } = browserApi;
    return choice === 'follow'
      ? (await (on ? users.follow({ handle }) : users.unfollow({ handle }))).following
      : (await (on ? users.mute({ handle }) : users.unmute({ handle }))).muted;
  }
  const { tag } = target;
  const { tags } = browserApi;
  return choice === 'follow'
    ? (await (on ? tags.follow({ tag }) : tags.unfollow({ tag }))).following
    : (await (on ? tags.mute({ tag }) : tags.unmute({ tag }))).muted;
}
