import { PEOPLE_NAMES_MAX } from '@knowledge/contract';
import type { Words } from '../i18n/words';
import type { ApiClient, NoteSummary } from './api';
import { escapeHtml } from './file-cards';
import type { NoteWords } from './note-display';

/**
 * 本文とコメントの @ユーザー名 に、その人のいまの表示名を添える。
 * 公開時の変換（packages/markdown）が書くのは <a href="/users/{名前}" class="mention">@{ユーザー名}</a> だけ。
 * 表示名はあとから変わるので、保存した HTML には書かず、読むときに取る（POST /users/names）。
 * 添えた名前（.mention-name）は書いた人の文ではないので、本文の引用では読まない（body-quote.ts）
 */
const MENTION = /(<a href="\/users\/[^"]+" class="mention">@([^<]+))<\/a>/g;

type Person = Pick<NoteSummary['author'], 'handle' | 'displayName' | 'disabled'>;
/** 小文字のユーザー名から、その人 */
export type MentionedPeople = ReadonlyMap<string, Person>;

/** html の並びの中で呼んだ人の、いまの名前。取れなかった回（API の不調）の人は入れず、名前のために本文を落とさない */
export async function findMentionedPeople(
  html: readonly string[],
  api: { users: Pick<ApiClient['users'], 'names'> },
): Promise<MentionedPeople> {
  // 文字の大小が違っても同じ人（ユーザー名は小文字）
  const handles = [
    ...new Set(
      html.flatMap((h) => [...h.matchAll(MENTION)].map((m) => (m[2] ?? '').toLowerCase())),
    ),
  ];
  const chunks: string[][] = [];
  for (let i = 0; i < handles.length; i += PEOPLE_NAMES_MAX) {
    chunks.push(handles.slice(i, i + PEOPLE_NAMES_MAX));
  }
  const found = await Promise.all(
    chunks.map((chunk) =>
      api.users.names({ handles: chunk }).then(
        ({ users }) => users,
        () => [],
      ),
    ),
  );
  return new Map(found.flat().map((person) => [person.handle, person]));
}

/** 名前が分かった人の @ユーザー名 のリンクの中に、表示名を添える。表示名がユーザー名と同じなら添えない */
export const fillMentionNames = (
  html: string,
  people: MentionedPeople,
  t: Words<'BodyCards'>,
  { authorName }: Pick<NoteWords, 'authorName'>,
): string =>
  html.replace(MENTION, (link, open: string, handle: string) => {
    const person = people.get(handle.toLowerCase());
    if (person === undefined) return link;
    const name = authorName(person);
    if (name.toLowerCase() === handle.toLowerCase()) return link;
    return `${open}<span class="mention-name">${escapeHtml(t('mentionName', { name }))}</span></a>`;
  });
