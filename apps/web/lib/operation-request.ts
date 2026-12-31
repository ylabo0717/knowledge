import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { AdminUsersQuery } from './admin-users';
import type {
  AdminUser,
  ApiToken,
  AuditLog,
  NotificationMails,
  OperationRequest,
  OperationRequestReview,
} from './api';
import type { PublishTarget } from './autosave';
import { localeNames } from './locale';
import { permissionLabel } from './token-display';

/** AI エージェントなどからの依頼を、本人が確かめる画面での見せ方 */

type Operation = OperationRequest['operation'];

/** 取り消せないか、いまあるものを書き換える操作。ボタンを赤くする */
const DANGEROUS: ReadonlySet<Operation> = new Set<Operation>([
  'admin.users.disable',
  'admin.users.reject',
  'admin.users.revokeAccess',
  'me.avatar.delete',
  'me.tokens.revert',
  'me.tokens.revoke',
  'notes.purge',
  'notes.takeOver',
]);
export const isDangerous = (operation: Operation) => DANGEROUS.has(operation);

/**
 * 依頼の入力のうち、画面に出さない項目。対象の ID は、API が読んだいまの名前（target）で見せる。
 * 確認したときの番号と変更前の値は、違っていれば API が断る
 */
const HIDDEN_INPUT: ReadonlySet<string> = new Set([
  'id',
  'params.id',
  'tokenId',
  'attachmentId',
  'notes.addReader:handle',
  'noteIds',
  'selected.id',
  'selected.revision',
  'headers.if-match',
  'body.sessionGeneration',
  'baseNoteIds',
  'baseDisplayName',
  'baseIntroduction.affiliation',
  'baseIntroduction.bio',
  'baseIntroduction.interests',
  'me.exportZip:version',
  'cursor',
  'admin.users.transferNotes:to',
  'admin.users.transferNotes:expected.count',
  'admin.users.transferNotes:expected.changed',
  'admin.users.transferNotes:expected.books',
  'admin.users.transferNotes:expected.selection.noteNumbers',
  'admin.users.transferNotes:expected.selection.bookIds',
  'admin.users.transferNotes:expected.selection.totalNotes',
  'admin.users.transferNotes:expected.selection.totalBooks',
  'publishedRevision',
  'expectedCommentVersion',
  'confirmSecrets',
  'confirmed.visibility',
  'confirmed.readers',
  'confirmed.coEditors',
  'body.publishedRevision',
  'body.coEditors',
  'body.expectedSuccessorId',
  'body.confirmSecrets',
]);

/** 隠した項目のうち、対象を見分けられるもの。終わったあとや対象を読めないときに、この名前で出す */
const TARGETS: Readonly<Record<string, 'id' | 'reader' | 'newOwner'>> = {
  id: 'id',
  'params.id': 'id',
  tokenId: 'id',
  attachmentId: 'id',
  'notes.addReader:handle': 'reader',
  'admin.users.transferNotes:to': 'newOwner',
};

export interface RequestWords {
  t: Words<'OperationRequest'>;
  permission: Words<'TokenPermission'>;
  editorMode: Words<'EditorMode'>;
  mails: Words<'MailSettings'>;
  visibility: Words<'Visibility'>;
  role: Words<'UserRole'>;
  users: Words<'Admin'>;
  audit: Words<'AuditLogs'>;
  formatDateTime: (iso: string) => string;
  displayTitle: (title: string) => string;
}

const visibility = (label: 'visibility' | 'newVisibility') => ({
  label: ({ t }: RequestWords) => t(`input.${label}`),
  value: (value: PublishTarget['visibility'], words: RequestWords) =>
    words.visibility(`choice.${value}`),
});

const onOff = (on: boolean, { t }: RequestWords) => t(on ? 'on' : 'off');

/** 入力の項目の名前と、値の見せ方。値の形は、API が依頼を受けたときに確かめている */
const FIELDS: Record<
  string,
  { label: (words: RequestWords) => string; value?: (value: never, words: RequestWords) => string }
> = {
  'me.tokens.create:name': { label: ({ t }) => t('input.name') },
  'me.exportZip:mode': {
    label: ({ t }) => t('input.mode'),
    value: (mode: 'all' | 'selected', { t }) => t(`exportMode.${mode}`),
  },
  'admin.users.update:role': {
    label: ({ users }) => users('role'),
    value: (role: AdminUser['role'], words) => words.role(role),
  },
  'admin.users.list:q': { label: ({ t }) => t('input.search') },
  'admin.users.list:filter': {
    label: ({ users }) => users('filters'),
    value: (filter: NonNullable<AdminUsersQuery['filter']>, { users }) => users(`filter.${filter}`),
  },
  'admin.auditLogs:handle': { label: ({ audit }) => audit('person') },
  'admin.auditLogs:action': {
    label: ({ audit }) => audit('kind'),
    value: (kind: AuditLog['action'], { audit }) => audit(`kinds.${kind}`),
  },
  'admin.auditLogs:from': { label: ({ audit }) => audit('from') },
  'admin.auditLogs:to': { label: ({ audit }) => audit('to') },
  limit: { label: ({ t }) => t('input.limit') },
  visibility: visibility('visibility'),
  readers: { label: ({ t }) => t('input.readers') },
  'body.visibility': visibility('visibility'),
  'body.readers': { label: ({ t }) => t('input.readers') },
  'body.audience.visibility': visibility('newVisibility'),
  'body.audience.readers': { label: ({ t }) => t('input.newReaders') },
  'body.clearOutdated': { label: ({ t }) => t('input.clearOutdated'), value: onOff },
  scopes: {
    label: ({ t }) => t('input.scopes'),
    value: (scopes: ApiToken['scopes'], { permission }) => permissionLabel(scopes, permission),
  },
  expiresInDays: {
    label: ({ t }) => t('input.expiresInDays'),
    value: (days: number | null, { t }) => (days === null ? t('never') : t('days', { days })),
  },
  since: {
    label: ({ t }) => t('input.since'),
    value: (since: string | null, { t, formatDateTime }) =>
      since === null ? t('always') : t('after', { at: formatDateTime(since) }),
  },
  displayName: { label: ({ t }) => t('input.displayName') },
  'introduction.affiliation': { label: ({ t }) => t('input.affiliation') },
  'introduction.bio': { label: ({ t }) => t('input.bio') },
  'introduction.interests': { label: ({ t }) => t('input.interests') },
  editorMode: {
    label: ({ t }) => t('input.editorMode'),
    value: (mode: 'live' | 'source', { editorMode }) => editorMode(`mode.${mode}`),
  },
  locale: {
    label: ({ t }) => t('input.locale'),
    value: (locale: Locale) => localeNames[locale],
  },
  siteGuideSeen: { label: ({ t }) => t('input.siteGuideSeen'), value: (_, { t }) => t('on') },
  'notificationMails.published': {
    label: ({ mails }) => mails('kind.published'),
    value: (choice: NotificationMails['published'], { mails }) => mails(`published.${choice}`),
  },
  ...Object.fromEntries(
    (['comment', 'reply', 'mention', 'shared', 'invited', 'like', 'link', 'weekly'] as const).map(
      (kind) => [
        `notificationMails.${kind}`,
        {
          label: ({ mails }: RequestWords) => mails(`kind.${kind}`),
          value: onOff,
        },
      ],
    ),
  ),
};
/** 操作ごとの場所（操作:項目）があれば、それを使う。同じ名前の項目が、操作によって違う意味になる */
const keyIn = (known: (key: string) => boolean, operation: Operation, path: string) =>
  [`${operation}:${path}`, path].find(known);
const fieldKey = (operation: Operation, path: string) =>
  keyIn((key) => Object.hasOwn(FIELDS, key), operation, path);
const isHidden = (operation: Operation, path: string) =>
  keyIn((key) => HIDDEN_INPUT.has(key), operation, path) !== undefined;
/** 見せ方を決めた項目か */
export const isKnown = (operation: Operation, path: string) =>
  isHidden(operation, path) || fieldKey(operation, path) !== undefined;

/** 入力を、項目の場所と値に分ける。並びの中の項目は、同じ場所として並べる */
function leaves(value: unknown, path = ''): [path: string, value: unknown][] {
  if (value === null || typeof value !== 'object') return [[path, value]];
  if (Array.isArray(value)) {
    return value.some((item) => typeof item === 'object')
      ? value.flatMap((item) => leaves(item, path))
      : [[path, value]];
  }
  return Object.entries(value).flatMap(([name, child]) =>
    leaves(child, path === '' ? name : `${path}.${name}`),
  );
}

export interface RequestRow {
  label: string;
  value: string;
  detail?: string | null;
  /** 見て確かめる画像のパス */
  image?: string;
  /** 中身を開いて確かめるページのパス */
  href?: string;
}

function shownValue(key: string | undefined, value: unknown, words: RequestWords): string {
  const shown =
    FIELDS[key ?? '']?.value?.(value as never, words) ??
    (typeof value === 'string'
      ? value
      : Array.isArray(value)
        ? value.join(words.t('separator'))
        : JSON.stringify(value));
  return shown || words.t('none');
}

/** 依頼の対象と内容。変更する項目には、いまの値を添える。知らない項目があれば、隠さず、名前と値をそのまま出す */
export function requestRows(
  operation: Operation,
  { target, current }: Pick<OperationRequestReview, 'target' | 'current'>,
  input: unknown,
  words: RequestWords,
): RequestRow[] {
  const { t } = words;
  const rows: RequestRow[] = target.map(({ field, value, detail, image, page }) => ({
    label: t(`target.${field}`),
    value:
      field === 'userState'
        ? t(`userState.${value as 'active' | 'disabled' | 'pending'}`)
        : value === null
          ? t('none')
          : words.displayTitle(value),
    detail,
    image,
    href: page,
  }));
  const now = new Map(leaves(current ?? {}));
  const values = new Map(leaves(input));
  for (const [path, value] of target.length === 0 ? values : []) {
    const key = keyIn((one) => Object.hasOwn(TARGETS, one), operation, path);
    const field = key && TARGETS[key];
    if (field) rows.push({ label: t(`target.${field}`), value: String(value) });
  }
  // 入力になければ、その項目は空になる
  for (const path of now.keys()) if (!values.has(path)) values.set(path, '');
  // 保存した入力は順番を覚えていないので、決めた順に並べる。知らない項目は先頭に出す
  const order = Object.keys(FIELDS);
  const sorted = [...values]
    .map(([path, value]) => ({ path, value, key: fieldKey(operation, path) }))
    .toSorted((a, b) => order.indexOf(a.key ?? '') - order.indexOf(b.key ?? ''));
  for (const { path, value, key } of sorted) {
    if (isHidden(operation, path)) continue;
    const before = now.get(path);
    rows.push({
      label: FIELDS[key ?? '']?.label(words) ?? path,
      value: shownValue(key, value, words),
      ...(before !== undefined && {
        detail: t('current', {
          value: before === null ? t('none') : shownValue(key, before, words),
        }),
      }),
    });
  }
  return rows;
}
