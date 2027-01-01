import { authorSearchText, foldName, type Viewer } from '../domain/note.js';
import { normalizeEmail } from '../domain/session.js';
import type { MentionCandidate, User, UserRepository } from '../ports/index.js';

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

/**
 * まとめて入れた 1 人分の文字（entry）に当たる人。
 * - one: 名前・ユーザー名・メールアドレスのどれかがぴったり同じ人が 1 人だけいる
 * - some: 同じ名前の人が 2 人以上いるか、一部だけが同じ人がいる。どの人かは選ばせる
 * - none: 当たる人がいない（無効になった人も）
 * - self: 自分（同じ名前の人がほかにいれば some）
 */
export type PersonMatch = { entry: string } & (
  | { kind: 'one' | 'some'; users: MentionCandidate[] }
  | { kind: 'none' | 'self' }
);

/** 一度に読む候補の数。これだけ見つかったら、ほかにも当たる人がいるかもしれないので、1 人に決めない */
const MATCH_LIMIT = 20;

/**
 * 名前・ユーザー名・メールアドレスを並べて入れたものから、当たる人を 1 つずつ探す（POST /users/match）。名前の照合は GET /users と同じ。
 * メールアドレスは、全部が同じときだけ返す。アドレスを画面に出さない設定でも探せるのは、渡した人がもう知っているアドレスだけだから
 */
export async function matchPeople(
  deps: { users: Pick<UserRepository, 'findById' | 'findByEmail' | 'searchActive'> },
  viewer: Viewer,
  entries: string[],
): Promise<PersonMatch[]> {
  const me = await deps.users.findById(viewer.userId);
  const matches: PersonMatch[] = [];
  for (const entry of entries) matches.push({ entry, ...(await matchPerson(deps, me, entry)) });
  return matches;
}

async function matchPerson(
  { users }: Parameters<typeof matchPeople>[0],
  me: User | null,
  entry: string,
): Promise<{ kind: 'one' | 'some'; users: MentionCandidate[] } | { kind: 'none' | 'self' }> {
  if (/.@/.test(entry)) {
    const found = await users.findByEmail(normalizeEmail(entry));
    if (found === null || found.disabled || found.pending) return { kind: 'none' };
    if (found.id === me?.id) return { kind: 'self' };
    const { id, handle, displayName, introduction } = found;
    return {
      kind: 'one',
      users: [{ id, handle, displayName, disabled: false, affiliation: introduction.affiliation }],
    };
  }
  const text = authorSearchText(entry);
  const isExact = ({ handle, displayName }: { handle: string; displayName: string }) =>
    foldName(handle) === text || compact(foldName(displayName)) === compact(text);
  const found = await users.searchActive({
    text,
    excludeId: me?.id ?? '',
    limit: MATCH_LIMIT,
  });
  const exact = found.filter(isExact);
  // 自分と同じ名前の人がいれば、その人のことかもしれない
  if (me !== null && isExact(me)) {
    return exact.length === 0 ? { kind: 'self' } : { kind: 'some', users: exact };
  }
  if (found.length === 0) return { kind: 'none' };
  if (found.length === MATCH_LIMIT || exact.length === 0) return { kind: 'some', users: found };
  return { kind: exact.length === 1 ? 'one' : 'some', users: exact };
}

const compact = (name: string) => name.replaceAll(' ', '');
