import { tagKey, tagKeyText } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import type { Words } from '../i18n/words';
import type { FollowedNote, MyFollows, NoteSummary } from './api';
import type { ApiErrorText } from './api-error-message';
import { type NoteWords, tagPath, userPath } from './note-display';

/** フォロー・ミュートする人かタグ。ノートはミュートだけなので、含めずに sendNoteMute（lib/note-mutes.ts）で送る。タグは URL に書いたままの表記でよく（API がそろえる）、人はユーザー名 */
export type FollowTarget = { kind: 'tag'; tag: string } | { kind: 'author'; handle: string };

/**
 * フォロー中の一覧のカードに添える掲載理由のリンク。書いた人を先に、タグはノートのタグの順。
 * 行き先はその人・タグのページで、そこでフォローをやめられる。タグはほかの画面と同じく # を付けずに出す
 */
export function followReasonLinks(
  note: Pick<NoteSummary, 'author'>,
  reasons: FollowedNote['reasons'],
  { authorName }: Pick<NoteWords, 'authorName'>,
  t: Words<'NoteItem'>,
): { label: string; href: string }[] {
  return [
    ...(reasons.author
      ? [
          {
            label: t('followAuthor', { author: authorName(note.author) }),
            href: userPath(note.author.handle),
          },
        ]
      : []),
    ...reasons.tags.map((tag) => ({ label: t('followTag', { tag }), href: tagPath(tag) })),
  ];
}

/** フォローかミュート。1 つのタグも 1 人の相手も、どちらか一方だけを選べる */
export type FollowChoice = 'follow' | 'mute';

/** target を自分がフォロー・ミュートしているか（GET /me/follows）。どちらでもなければ null。タグは表記をそろえて比べ、人はユーザー名で比べる */
export function followChoice(follows: MyFollows, target: FollowTarget): FollowChoice | null {
  if (target.kind === 'tag') {
    const key = tagKey(target.tag);
    if (follows.tags.some((tag) => tagKey(tag.name) === key)) return 'follow';
    return follows.mutedTags.some((tag) => tagKey(tag.name) === key) ? 'mute' : null;
  }
  const { handle } = target;
  if (follows.authors.some((author) => author.handle === handle)) return 'follow';
  return follows.mutedAuthors.some((author) => author.handle === handle) ? 'mute' : null;
}

/** 設定の「フォローとミュート」に出す相手。人は名前とアイコンに、ノートは題と書いた人の名前に使う項目も持つ */
export type FollowSubject =
  | Extract<FollowTarget, { kind: 'tag' }>
  | ({ kind: 'author' } & NoteSummary['author'])
  | ({ kind: 'note' } & Pick<NoteSummary, 'id' | 'title' | 'author'>);

/** target に選べるもの。ノートはミュートだけ。無効になった人は、フォローもミュートもし直せない（いましているものの解除だけできる） */
export function choicesFor(target: FollowSubject): readonly FollowChoice[] {
  if (target.kind === 'note') return ['mute'];
  return target.kind === 'author' && target.disabled ? [] : ['follow', 'mute'];
}

/**
 * 設定の「フォローとミュート」の一覧の行。listed は並べる方（フォロー中かミュート中）、on はいまもそうしているか。
 * 一覧で解除した行は、押し間違いを戻せるよう、on を false にして残す
 */
export interface FollowRow {
  target: FollowSubject;
  listed: FollowChoice;
  on: boolean;
}

/** 相手を見分ける値。人とノートは、名前や題が変わっても同じまま */
export const subjectKey = (target: FollowSubject): string =>
  `${target.kind}:${target.kind === 'tag' ? tagKeyText(tagKey(target.tag)) : target.id}`;

const rowOf = (rows: FollowRow[], target: FollowSubject): FollowRow | undefined =>
  rows.find((row) => subjectKey(row.target) === subjectKey(target));

/** target をいまフォロー・ミュートしているか。どちらでもなければ null */
export function choiceOf(rows: FollowRow[], target: FollowSubject): FollowChoice | null {
  const row = rowOf(rows, target);
  return row?.on ? row.listed : null;
}

/** 自分のフォローとミュート（GET /me/follows）の行。人とタグとノートを混ぜて、新しい順 */
export function followRows({
  tags,
  authors,
  mutedTags,
  mutedAuthors,
  mutedNotes,
}: MyFollows): FollowRow[] {
  const row = (at: string, listed: FollowChoice, target: FollowSubject) => ({
    at: Date.parse(at),
    row: { target, listed, on: true },
  });
  return [
    ...tags.map(({ name, followedAt }) => row(followedAt, 'follow', { kind: 'tag', tag: name })),
    ...authors.map(({ followedAt, ...user }) =>
      row(followedAt, 'follow', { kind: 'author', ...user }),
    ),
    ...mutedTags.map(({ name, mutedAt }) => row(mutedAt, 'mute', { kind: 'tag', tag: name })),
    ...mutedAuthors.map(({ mutedAt, ...user }) =>
      row(mutedAt, 'mute', { kind: 'author', ...user }),
    ),
    ...mutedNotes.map(({ mutedAt, ...note }) => row(mutedAt, 'mute', { kind: 'note', ...note })),
  ]
    .sort((a, b) => b.at - a.at)
    .map((dated) => dated.row);
}

/**
 * 画面を読み直して届いた一覧に、いまの行を合わせる。届いた一覧が正。
 * いまの行は順番を変えず、一覧から消えた行は解除した行として残す。新しい行は先頭に足す
 */
export function reconcile(rows: FollowRow[], follows: MyFollows): FollowRow[] {
  const added = new Map(followRows(follows).map((row) => [subjectKey(row.target), row]));
  const kept = rows.map((row) => {
    const key = subjectKey(row.target);
    const saved = added.get(key);
    added.delete(key);
    return saved ?? { ...row, on: false };
  });
  return [...added.values(), ...kept];
}

/**
 * ボタンを押して API が返した状態（choice）を、行に反映する。解除と、同じ方をやり直したときは行を動かさない。
 * もう一方に入れ替えた行と、並んでいなかった相手（検索の結果）は先頭に置く
 */
export function applyChoice(
  rows: FollowRow[],
  target: FollowSubject,
  choice: FollowChoice | null,
): FollowRow[] {
  const now = rowOf(rows, target);
  if (choice === null || choice === now?.listed) {
    return rows.map((row) => (row === now ? { ...row, on: choice !== null } : row));
  }
  return [{ target, listed: choice, on: true }, ...rows.filter((row) => row !== now)];
}

/** フォロー・ミュートする・やめるを送れなかったときの知らせ。relogin ならログインし直させる */
export interface FollowFailure {
  message: string;
  relogin: boolean;
}

/**
 * フォロー・ミュートする・やめるを送れなかったときの知らせを作る。choice は押した方、want は送ろうとした状態（するなら true）。
 * ログインが切れたらログインし直させ、API が断ったわけ（自分や無効になった人をフォロー・ミュートしようとした）はそのまま出す。
 * 通信が切れたかサーバーで問題が起きたら、内部のわけは出さずに押し直させる
 */
export function followFailure(
  error: unknown,
  choice: FollowChoice,
  want: boolean,
  t: Words<'Follow'>,
  errorText: ApiErrorText,
): FollowFailure {
  if (error instanceof ORPCError && error.status < 500) {
    if (error.status === 401) return { message: t('expired'), relogin: true };
    return { message: errorText(error), relogin: false };
  }
  return { message: t(want ? 'failed' : 'undoFailed', { action: choice }), relogin: false };
}
