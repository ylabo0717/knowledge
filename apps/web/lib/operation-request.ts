import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { ApiToken, NotificationMails, OperationRequest, OperationRequestTarget } from './api';
import { localeNames } from './locale';
import { permissionLabel } from './token-display';

/** AI エージェントなどからの依頼を、本人が確かめる画面での見せ方 */

type Operation = OperationRequest['operation'];

/** 取り消せないか、いまあるものを書き換える操作。ボタンを赤くする */
const DANGEROUS: ReadonlySet<Operation> = new Set<Operation>([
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
export const HIDDEN_INPUT: ReadonlySet<string> = new Set([
  'params.id',
  'tokenId',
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
]);

export interface RequestWords {
  t: Words<'OperationRequest'>;
  permission: Words<'TokenPermission'>;
  editorMode: Words<'EditorMode'>;
  mails: Words<'MailSettings'>;
  formatDateTime: (iso: string) => string;
}

/** 入力の項目の名前と、値の見せ方。値の形は、API が依頼を受けたときに確かめている */
const FIELDS: Record<
  string,
  { label: (words: RequestWords) => string; value?: (value: never, words: RequestWords) => string }
> = {
  name: { label: ({ t }) => t('input.name') },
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
          value: (on: boolean, { t }: RequestWords) => t(on ? 'on' : 'off'),
        },
      ],
    ),
  ),
};
export const isLabeled = (path: string) => Object.hasOwn(FIELDS, path);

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
}

/** 依頼の内容。知らない項目があれば、隠さず、名前と値をそのまま出す */
export function inputRows(input: unknown, words: RequestWords): RequestRow[] {
  return leaves(input).flatMap(([path, value]) => {
    if (HIDDEN_INPUT.has(path)) return [];
    const field = FIELDS[path];
    const shown =
      field?.value?.(value as never, words) ??
      (typeof value === 'string'
        ? value
        : Array.isArray(value)
          ? value.join(words.t('separator'))
          : JSON.stringify(value));
    return [{ label: field?.label(words) ?? path, value: shown || words.t('none') }];
  });
}

/** 依頼の対象のいまの中身 */
export function targetRows(
  target: OperationRequestTarget[],
  words: RequestWords & { untitled: string },
): RequestRow[] {
  return target.map(({ field, value, detail }) => ({
    label: words.t(`target.${field}`),
    value:
      value === null
        ? words.t('none')
        : value === ''
          ? words.untitled
          : field === 'editorMode' || field === 'locale'
            ? (FIELDS[field]?.value?.(value as never, words) ?? value)
            : value,
    detail,
  }));
}
