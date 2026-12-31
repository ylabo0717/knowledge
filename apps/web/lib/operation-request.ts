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

/** 操作の対象になるもの。ほかは、変更する項目 */
type Subject = Exclude<
  OperationRequestTarget['field'],
  'displayName' | 'affiliation' | 'bio' | 'interests' | 'editorMode' | 'locale'
>;

export interface RequestRow {
  label: string;
  value: string;
  detail?: string | null;
}

/** 変更前の値も見せる項目の、入力での場所。入力になければ、その項目は空になる */
const CHANGED: Partial<Record<OperationRequestTarget['field'], string>> = {
  displayName: 'displayName',
  affiliation: 'introduction.affiliation',
  bio: 'introduction.bio',
  interests: 'introduction.interests',
  editorMode: 'editorMode',
  locale: 'locale',
};

function shownValue(path: string, value: unknown, words: RequestWords): string {
  const shown =
    FIELDS[path]?.value?.(value as never, words) ??
    (typeof value === 'string'
      ? value
      : Array.isArray(value)
        ? value.join(words.t('separator'))
        : JSON.stringify(value));
  return shown || words.t('none');
}

/** 依頼の対象と内容。変更する項目には、いまの値を添える。知らない項目があれば、隠さず、名前と値をそのまま出す */
export function requestRows(
  target: OperationRequestTarget[],
  input: unknown,
  words: RequestWords & { untitled: string },
): RequestRow[] {
  const { t } = words;
  const values = new Map(leaves(input));
  const current = new Map<string, string>();
  const rows: RequestRow[] = [];
  for (const { field, value, detail } of target) {
    const path = CHANGED[field];
    if (path === undefined) {
      const shown = value === null ? t('none') : value || words.untitled;
      rows.push({ label: t(`target.${field as Subject}`), value: shown, detail });
    } else {
      current.set(path, value === null ? t('none') : shownValue(path, value, words));
      if (!values.has(path)) values.set(path, '');
    }
  }
  // 保存した入力は順番を覚えていないので、決めた順に並べる。知らない項目は先頭に出す
  const order = Object.keys(FIELDS);
  const sorted = [...values].toSorted(([a], [b]) => order.indexOf(a) - order.indexOf(b));
  for (const [path, value] of sorted) {
    if (HIDDEN_INPUT.has(path)) continue;
    const before = current.get(path);
    rows.push({
      label: FIELDS[path]?.label(words) ?? path,
      value: shownValue(path, value, words),
      ...(before !== undefined && { detail: t('current', { value: before }) }),
    });
  }
  return rows;
}
