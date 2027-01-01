import {
  authorSearchText,
  foldName,
  readableBy,
  type Viewer,
  withoutSpaces,
} from '../domain/note.js';
import { emailDomain, normalizeEmail } from '../domain/session.js';
import type { MentionCandidate, NoteRepository, User, UserRepository } from '../ports/index.js';
import { getNote } from './notes.js';
import { personOf } from './people.js';

/**
 * 読者・共同編集者・メンションの候補（GET /users）。表示名かユーザー名に q を含む有効な人を、q と同じ人、q で始まる人の順に先にして limit 人まで返す。自分は除く。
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
 * ノートのコメントで呼ぶ人の候補。人と並びは listMentionCandidates と同じで、そのノートを読めるかを canRead で足す。
 * 読めない人は呼んでも知らせが届かないので、選ぶ前に見分けられるようにする。自分が読めないノートなら null
 */
export async function listCommentMentionCandidates(
  deps: { users: Pick<UserRepository, 'searchActive'>; notes: NoteRepository },
  viewer: Viewer,
  noteId: string,
  query: { q?: string; limit: number },
): Promise<(MentionCandidate & { canRead: boolean })[] | null> {
  const [note, users] = await Promise.all([
    getNote(deps, viewer, noteId),
    listMentionCandidates(deps, viewer, query),
  ]);
  if (note === null) return null;
  return users.map((user) => ({ ...user, canRead: readableBy(note, user.id) }));
}

/**
 * まとめて入れた 1 人分の文字（entry）に当たる人。
 * - one: 名前・ユーザー名・メールアドレスのどれかがぴったり同じ人が 1 人だけいる
 * - some: 同じ名前の人が 2 人以上いるか、一部だけが同じ人がいる。どの人かは選ばせる
 * - none: 当たる人がいない（無効になった人も）
 * - self: 自分（同じ名前の人がほかにいれば some）
 */
export interface PersonMatch {
  entry: string;
  kind: 'one' | 'some' | 'none' | 'self';
  /** none と self では空 */
  users: MentionCandidate[];
}

/** 一度に読む候補の数。searchActive はぴったり同じ人を先に返すので、似た名前の人が多くても、同じ人が漏れて 1 人に決まることはない */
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
  for (const entry of entries)
    matches.push({ entry, ...(await matchPerson(deps, viewer, me, entry)) });
  return matches;
}

async function matchPerson(
  { users }: Parameters<typeof matchPeople>[0],
  viewer: Viewer,
  me: User | null,
  entry: string,
): Promise<Omit<PersonMatch, 'entry'>> {
  // 表示名に @ が入っている人もいるので、アドレスの形のものだけをアドレスとして探す
  const email = normalizeEmail(entry);
  if (emailDomain(email) !== null) {
    const found = await users.findByEmail(email);
    if (found === null || found.disabled || found.pending) return { kind: 'none', users: [] };
    if (found.id === viewer.userId) return { kind: 'self', users: [] };
    const { affiliation } = found.introduction;
    return { kind: 'one', users: [{ ...personOf(found), affiliation }] };
  }
  const text = authorSearchText(entry);
  // 「@」だけを入れると空になる。空の語は全員に当たる
  if (withoutSpaces(text) === '') return { kind: 'none', users: [] };
  const isExact = ({ handle, displayName }: { handle: string; displayName: string }) =>
    foldName(handle) === text || withoutSpaces(foldName(displayName)) === withoutSpaces(text);
  const found = await users.searchActive({ text, excludeId: viewer.userId, limit: MATCH_LIMIT });
  const exact = found.filter(isExact);
  // 自分と同じ名前の人がいれば、その人のことかもしれない
  if (me !== null && isExact(me)) {
    return { kind: exact.length === 0 ? 'self' : 'some', users: exact };
  }
  if (exact.length > 0) return { kind: exact.length === 1 ? 'one' : 'some', users: exact };
  return { kind: found.length === 0 ? 'none' : 'some', users: found };
}
