import type { StoredComment } from './comment.js';
import type { Locale } from './locale.js';
import { type MailTemplates, type MailText, renderMail, toMailLine } from './mail-template.js';
import type { AuthorType } from './note.js';
import { linkFromMail } from './usage.js';

/**
 * 通知の種類。
 * comment は自分のノートへのコメント（返信も含む）、reply は自分のコメントへの返信、mention はノートの本文かコメントで
 * @ユーザー名 で呼ばれたこと、shared は「指定した人だけ」のノートを読める人に選ばれたこと、invited は共同編集者に選ばれたこと、like は自分のノートか自分のコメントへのいいね、link はほかの人のノートから自分のノートへのリンク、
 * published はほかの人がノートを初めて公開したこと、suggested は自分のノートに読者から修正提案が届いたこと、
 * suggestion_decided は自分が読者として送った修正提案を、書き手が決めたこと
 */
export type NotificationKind =
  | 'comment'
  | 'reply'
  | 'mention'
  | 'shared'
  | 'invited'
  | 'like'
  | 'link'
  | 'published'
  | InAppKind;

/** 画面の通知の一覧だけで知らせ、メールにしない種類 */
type InAppKind = 'suggested' | 'suggestion_decided';

export const isInAppKind = (kind: NotificationKind): kind is InAppKind =>
  kind === 'suggested' || kind === 'suggestion_decided';

/** 画面の通知の一覧に出す種類。published はメールだけで知らせる（全員のノートが並ぶと、自分への反応が埋もれるため。画面ではトップの一覧と、フォロー中の新着で分かる） */
export type InboxKind = Exclude<NotificationKind, 'published'>;

export const isInboxKind = (kind: NotificationKind): kind is InboxKind => kind !== 'published';

/** ノートに名前を挙げられた人への通知の種類。人ごとに 1 回だけ知らせるために、もう知らせた人を調べる */
export type NamedKind = Extract<NotificationKind, 'mention' | 'shared' | 'invited'>;

/** メールでも知らせる種類 */
export type MailedKind = Exclude<NotificationKind, InAppKind>;

/** 本人が受け取るかを選べるメールの種類。weekly は週次のお知らせ（weeklyMail）で、画面の通知の一覧には出さない */
export type MailKind = MailedKind | 'weekly';

/** 新しいノートのメール（published）の受け取り方。all はすべて、following はフォローしている人かタグのノートだけ、off は受け取らない */
export type PublishedMails = 'all' | 'following' | 'off';

/** メールの種類ごとの、本人が選んだ受け取り方 */
export type NotificationMails = Record<Exclude<MailKind, 'published'>, boolean> & {
  published: PublishedMails;
};

/** kind のメールを受け取るか。published の following が当たるかは wantsPublished が決める */
export const receivesMail = (mails: NotificationMails, kind: MailKind): boolean =>
  mails[kind] !== false && mails[kind] !== 'off';

/** 新しいノートのメールを受け取るか。follows と mutes は、書いた人かタグのどれかをフォロー・ミュートしているか */
export const wantsPublished = (
  choice: PublishedMails,
  { follows, mutes }: { follows: boolean; mutes: boolean },
): boolean => !mutes && (choice === 'all' || (choice === 'following' && follows));

/** 送る通知。だれに、なにを知らせるか。中身（題・本文・名前）は送るときにいまの状態で読む */
export interface NotificationTarget {
  recipientId: string;
  kind: NotificationKind;
  /** link のときはリンク元のノート、mention のときは呼ばれたノート（コメントで呼ばれたなら、そのノート）、shared と invited のときは選ばれたノート、published のときは公開したノート。ほかは反応の付いたノート */
  noteId: string;
  /** コメントした人・いいねした人・リンク元のノートの公開中の版を書いた人。mention ならコメントかノートの公開中の版を書いた人。shared と invited と published ならノートの持ち主。suggested なら送った人、suggestion_decided なら決めた人 */
  actorId: string;
  /** comment と reply のときと、mention でコメントで呼ばれたときと、like でコメントに付いたときのコメント。ほかは null */
  commentId: string | null;
  /** link のときの、noteId から初めてリンクした、受け取る人のノート（1 つ以上）。ほかは null */
  linkedNoteIds: string[] | null;
  /** suggested と suggestion_decided のときの修正提案。ほかは null */
  suggestionId: string | null;
}

/** 修正提案の通知の鍵（notificationKey） */
export const suggestionKey = (kind: NotificationKind, suggestionId: string) =>
  `${kind}:${suggestionId}`;

/**
 * 同じ通知を 1 回だけにするための鍵。イベントは少なくとも 1 回配られるので、同じ鍵の通知は 2 つ目から作らない。
 * いいねは付いたもの（ノートかコメント）と付けた人の組で 1 回だけにし、取り消してから付け直しても知らせ直さない。
 * リンクとノートの本文のメンションと、読める人・共同編集者は、もう知らせたリンク先と人を通知を作る前に除く（notifyLinks と notifyNamed）ので、
 * 鍵では見分けず、通知の ID を使う。送らずにやめたものを、あとで知らせ直せるようにするため。
 * 初めて公開した知らせは、ノートと受け取る人の組で 1 回だけにする。
 * コメントの通知（コメント・返信・コメントのメンション）は、コメントと受け取る人の組で 1 回だけにする。
 * 修正提案は、届いたことも決まったことも、提案ごとに 1 回だけにする
 */
export function notificationKey({
  id,
  kind,
  noteId,
  actorId,
  commentId,
  recipientId,
  suggestionId,
}: NotificationTarget & { id: string }): string {
  if (suggestionId) return suggestionKey(kind, suggestionId);
  if (kind === 'like') return `like:${commentId ?? noteId}:${actorId}`;
  if (kind === 'published') return `published:${noteId}:${recipientId}`;
  return commentId === null ? `${kind}:${id}` : `${kind}:${commentId}:${recipientId}`;
}

/**
 * コメントを知らせる相手。ノートの持ち主にはコメント、返信先のコメントを書いた人には返信、本文で呼んだ人にはメンションとして知らせる。
 * 書いた本人には知らせず、1 人には 1 回だけ、返信・コメント・メンションの順で先に当たるもので知らせる
 */
export function commentTargets(
  comment: Pick<StoredComment, 'id' | 'noteId' | 'author' | 'mentionedUserIds'>,
  noteOwnerId: string,
  parentAuthorId: string | null,
): NotificationTarget[] {
  const actorId = comment.author.id;
  const target = (recipientId: string, kind: NotificationKind): NotificationTarget => ({
    recipientId,
    kind,
    noteId: comment.noteId,
    actorId,
    commentId: comment.id,
    linkedNoteIds: null,
    suggestionId: null,
  });
  const targets: NotificationTarget[] = [];
  if (parentAuthorId !== null && parentAuthorId !== actorId) {
    targets.push(target(parentAuthorId, 'reply'));
  }
  if (noteOwnerId !== actorId && noteOwnerId !== parentAuthorId) {
    targets.push(target(noteOwnerId, 'comment'));
  }
  const told = new Set([actorId, noteOwnerId, parentAuthorId]);
  for (const userId of comment.mentionedUserIds) {
    if (!told.has(userId)) targets.push(target(userId, 'mention'));
  }
  return targets;
}

/**
 * 通知のメールに書くもの。送るときにいまの状態で読んで集める。
 * いいねは、だれが押したかを見せないので、した人を書かない
 */
export type NotificationMailContent = {
  noteTitle: string;
  /** ノートを開く URL */
  url: string;
  /** 通知のメールを止められる設定の URL */
  settingsUrl: string;
} & (
  | {
      kind: 'comment' | 'reply' | 'mention' | 'published';
      /** コメントを書いた人か、mention がノートの本文なら公開中の版を書いた人、published ならノートの持ち主の表示名。無効になった人は null */
      actorName: string | null;
      /** コメントか、ノートの公開中の版を書いたのが人か AI か */
      actorType: AuthorType;
      /** コメントを書いた人がノートの本文から選んだ文。選んでいなければ null */
      passage: string | null;
      /** 引用する文。コメントの本文か、mention がノートの本文なら呼んだ所の一文、published なら本文の書き出し（なければ空） */
      quote: string;
    }
  | {
      kind: 'like';
      /** いいねの付いた、受け取る人のコメントの本文。ノートに付いたなら null */
      comment: string | null;
      /** まとめて知らせるいいねの数 */
      count: number;
    }
  | {
      kind: 'shared' | 'invited';
      /** ノートの持ち主の表示名。無効になった人は null */
      actorName: string | null;
    }
  | {
      kind: 'link';
      /** リンク元のノートの公開中の版を書いた人の表示名。無効になった人は null */
      actorName: string | null;
      /** リンク元の公開中の版を書いたのが人か AI か */
      actorType: AuthorType;
      /** リンクされた、受け取る人のノートの題と、リンクを含む一文（なければ空）。1 つ以上 */
      links: { title: string; sentence: string }[];
    }
);

/** メールに引くコメントと本文の文や、リンクと呼んだ所のまわりの長さの上限（文字）。長いものは続きをノートで読んでもらう */
export const MAIL_EXCERPT_LENGTH = 400;

/** 通知のメールの文面（MAIL_TEMPLATES）に入れる値の言葉 */
const mailWords = {
  ja: {
    untitled: '無題',
    /** 無効になった人の名前の代わり */
    formerMember: '退職者',
    title: (text: string) => `「${text}」`,
    actor: (name: string, byAgent: boolean) => `${name}さん${byAgent ? '（AI）' : ''}`,
    /** リンクされたノートの題（1 つのとき）か、件数 */
    linked: (linked: string | number) => (typeof linked === 'number' ? ` ${linked} 件` : linked),
    /** いいねの数。1 件のときは数を書かない */
    likes: (count: number) => (count === 1 ? '' : ` ${count} 件`),
    /** ノートの本文から選んだ文とコメントを続けて引くときの、それぞれの見出し */
    passageHeading: '本文の引用:',
    commentHeading: 'コメント:',
  },
  en: {
    untitled: 'Untitled',
    formerMember: 'Former employee',
    title: (text: string) => `“${text}”`,
    actor: (name: string, byAgent: boolean) => (byAgent ? `${name} (AI)` : name),
    linked: (linked: string | number) =>
      typeof linked === 'number' ? `${linked} of your notes` : `your note ${linked}`,
    likes: (count: number) => (count === 1 ? 'a like' : `${count} likes`),
    passageHeading: 'From the note:',
    commentHeading: 'Comment:',
  },
};

/** 通知のメールの件名と本文（平文）。題が空なら「無題」とする */
export function notificationMail(
  content: NotificationMailContent,
  locale: Locale,
  templates: MailTemplates,
): MailText {
  const words = mailWords[locale];
  const titleOf = (title: string) => words.title(toMailLine(title) || words.untitled);
  const common = {
    note: titleOf(content.noteTitle),
    url: linkFromMail(content.url),
    settingsUrl: linkFromMail(content.settingsUrl),
  };
  if (content.kind === 'like') {
    const values = { ...common, likes: words.likes(content.count) };
    return content.comment === null
      ? renderMail('note_like', locale, values, templates)
      : renderMail(
          'comment_like',
          locale,
          { ...values, quote: quoted(content.comment) },
          templates,
        );
  }
  const actorName = content.actorName ?? words.formerMember;
  if (!('actorType' in content)) {
    const values = { ...common, actor: words.actor(actorName, false) };
    return renderMail(content.kind, locale, values, templates);
  }
  const actor = words.actor(actorName, content.actorType === 'agent');
  if (content.kind === 'link') {
    const [first] = content.links;
    const single = content.links.length === 1 && first !== undefined;
    const linked = words.linked(single ? titleOf(first.title) : content.links.length);
    const quote = content.links
      .map(({ title, sentence }) =>
        [single ? '' : titleOf(title), sentence === '' ? '' : quoted(sentence)]
          .filter(Boolean)
          .join('\n'),
      )
      .join('\n\n');
    return renderMail('link', locale, { ...common, actor, linked, quote }, templates);
  }
  const quote = [
    ...(content.passage === null
      ? []
      : [words.passageHeading, quoted(content.passage), '', words.commentHeading]),
    ...(content.quote === '' ? [] : [quoted(content.quote)]),
  ].join('\n');
  return renderMail(content.kind, locale, { ...common, actor, quote }, templates);
}

/** 引用の行。長ければ先頭だけにする。改行として見せるメールソフトがある文字は、どれも行の区切りにし、「> 」の付かない行を作らせない */
function quoted(body: string): string {
  const chars = [...body];
  const excerpt =
    chars.length > MAIL_EXCERPT_LENGTH ? `${chars.slice(0, MAIL_EXCERPT_LENGTH).join('')}…` : body;
  return excerpt
    .split(/\r\n?|[\n\v\f\u0085\u2028\u2029]/)
    .map((line) => `> ${line}`)
    .join('\n');
}
