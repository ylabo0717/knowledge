import { authorSearchText, type Viewer } from '../domain/note.js';
import type { MentionCandidate, UserRepository } from '../ports/index.js';

/**
 * 読者・共同編集者・メンションの候補（GET /users）。表示名かユーザー名に q を含む有効な人を、q で始まる人を先にして limit 人まで返す。自分は除く。
 * q は authorSearchText でそろえてから比べ、省くか @ だけなら全員から返す。
 * 書いた人の候補（listAuthors）と違い、ノートを書いていない人も返す。書いたことのない人（読むだけの人）も呼べるようにするため
 */
export function listMentionCandidates(
  deps: { users: Pick<UserRepository, 'searchActive'> },
  viewer: Viewer,
  { q = '', limit }: { q?: string; limit: number },
): Promise<MentionCandidate[]> {
  return deps.users.searchActive({ text: authorSearchText(q), excludeId: viewer.userId, limit });
}
