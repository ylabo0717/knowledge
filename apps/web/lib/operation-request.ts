import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { AdminUsersQuery } from './admin-users';
import type {
  AdminUser,
  ApiToken,
  AuditLog,
  DiffLine,
  FailedDelivery,
  MailTemplate,
  NotificationMails,
  OperationRequest,
  OperationRequestReview,
} from './api';
import type { PublishTarget } from './autosave';
import { eventTypeText } from './event-type-text';
import { localeNames } from './locale';
import { securityLabels } from './mail-security';
import { paraphrasesText } from './search-paraphrases';
import { permissionLabel } from './token-display';

/** AI エージェントなどからの依頼を、本人が確かめる画面での見せ方 */

type Operation = OperationRequest['operation'];

/** 取り消せないか、いまあるものを書き換える操作。ボタンを赤くする */
const DANGEROUS: ReadonlySet<Operation> = new Set<Operation>([
  'admin.usageRecords.update',
  'admin.users.disable',
  'admin.users.reject',
  'admin.users.revokeAccess',
  'admin.webhooks.delete',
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
  'admin.webhooks.create:url',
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
  'body.relationIds',
  'body.confirmSecrets',
  'admin.siteGuide.update:startHere',
  'admin.siteGuide.update:startHere.kind',
  'admin.siteGuide.update:startHere.id',
]);

/** 隠した項目のうち、対象を見分けられるもの。終わったあとや対象を読めないときに、この名前で出す */
const TARGETS: Readonly<Record<string, 'id' | 'reader' | 'newOwner' | 'startHere' | 'webhook'>> = {
  'admin.webhooks.create:url': 'webhook',
  id: 'id',
  'params.id': 'id',
  tokenId: 'id',
  attachmentId: 'id',
  'notes.addReader:handle': 'reader',
  'admin.users.transferNotes:to': 'newOwner',
  'admin.siteGuide.update:startHere.id': 'startHere',
};

/** 対象の値のうち、名前ではなく種類や状態を表すものの見せ方 */
const TARGET_VALUES: Partial<
  Record<
    OperationRequestReview['target'][number]['field'] | 'id',
    (value: never, words: RequestWords) => string
  >
> = {
  userState: (state: 'active' | 'disabled' | 'pending', { t }) => t(`userState.${state}`),
  event: (type: FailedDelivery['type'], { deliveries }) => eventTypeText(type, deliveries),
  webhook: urlText,
  server: urlText,
  webhookAdded: dateTime,
  lastDelivered: dateTime,
};

/** 公開したあとの関係の相手。値がないのは、本人に読めなくなったから */
const RELATED_NOTES: ReadonlySet<OperationRequestReview['target'][number]['field']> = new Set([
  'exceptedNote',
  'supplementedNote',
  'requiredNote',
  'resolvedNote',
]);

/**
 * つなぐ先の URL。「\」・制御文字・似た形の文字などで、見た目と違うホストを指せるので、いつも実際につなぐ形で見せる。
 * 送られたままの形で見せるのは、末尾の「/」がないだけのときに限る。前後の空白は、契約と同じく先に除く
 */
function urlText(sent: string): string {
  const value = sent.trim();
  if (!URL.canParse(value)) return value;
  const { protocol, href } = new URL(value);
  // メールサーバーは「ホスト:ポート」で、URL ではない
  if (!/^https?:$/.test(protocol)) return value;
  return href === `${value}/` ? value : href;
}

function dateTime(at: string, { formatDateTime }: RequestWords): string {
  return formatDateTime(at);
}

/** 変える人が見ていた設定（base）。いまの値は API が読んで見せるので、出さない */
const isBase = (path: string) => path.startsWith('base.');

export interface RequestWords {
  t: Words<'OperationRequest'>;
  permission: Words<'TokenPermission'>;
  editorMode: Words<'EditorMode'>;
  mails: Words<'MailSettings'>;
  visibility: Words<'Visibility'>;
  role: Words<'UserRole'>;
  users: Words<'Admin'>;
  audit: Words<'AuditLogs'>;
  deliveries: Words<'Deliveries'>;
  /** 管理画面の設定の、それぞれの画面の言葉 */
  settings: {
    general: Words<'GlobalSettingsForm'>;
    guide: Words<'SiteGuideForm'>;
    announcement: Words<'AnnouncementForm'>;
    login: Words<'LoginSettingsForm'>;
    sso: Words<'SsoSettingsForm'>;
    mail: Words<'MailSettingsForm'>;
    templates: Words<'MailTemplates'>;
    semantic: Words<'SemanticSearchSettingsForm'>;
    records: Words<'UsageRecordsForm'>;
  };
  formatDateTime: (iso: string) => string;
  displayTitle: (title: string) => string;
}

const visibility = (label: 'visibility' | 'newVisibility') => ({
  label: ({ t }: RequestWords) => t(`input.${label}`),
  value: (value: PublishTarget['visibility'], words: RequestWords) =>
    words.visibility(`choice.${value}`),
});

const onOff = (on: boolean, { t }: RequestWords) => t(on ? 'on' : 'off');

interface Field {
  label: (words: RequestWords) => string;
  /** null を返すと「なし」になる */
  value?: (value: never, words: RequestWords) => string | null;
}

/** 同じ項目を、いくつもの場所（places。操作:その前の道）で使う */
const fieldsAt = (places: string[], fields: Record<string, Field>) =>
  Object.fromEntries(
    places.flatMap((place) =>
      Object.entries(fields).map(([name, field]) => [`${place}${name}`, field]),
    ),
  );

/** 管理画面の設定。名前と値は、設定の画面と同じ言葉にする */
const SETTINGS: Record<string, Field> = {
  ...fieldsAt(['admin.settings.update:'], {
    defaultEditorMode: {
      label: ({ settings }) => settings.general('editorMode'),
      value: (mode: 'live' | 'source', { editorMode }) => editorMode(`mode.${mode}`),
    },
    showProfileEmail: {
      label: ({ settings }) => settings.general('profileEmail'),
      value: (shown: boolean, { settings }) =>
        settings.general(shown ? 'everyone' : 'privateEmail'),
    },
    linkCards: {
      label: ({ settings }) => settings.general('linkCards'),
      value: (shown: boolean, { settings }) =>
        settings.general(shown ? 'linkCardsShown' : 'linkCardsOff'),
    },
    searchParaphrases: {
      label: ({ settings }) => settings.general('paraphrases'),
      value: (groups: string[][]) => paraphrasesText(groups),
    },
    fileMaxMib: { label: ({ settings }) => settings.general('fileMax') },
    uploadQuotaGib: {
      label: ({ settings }) => settings.general('uploadQuota'),
      value: (quota: number | null, { settings }) =>
        quota === null ? settings.general('noUploadQuota') : String(quota),
    },
  }),
  ...fieldsAt(['admin.siteGuide.update:'], {
    ja: { label: ({ settings }) => settings.guide('body.ja') },
    en: { label: ({ settings }) => settings.guide('body.en') },
  }),
  ...fieldsAt(['admin.announcement.update:'], {
    message: { label: ({ settings }) => settings.announcement('message') },
    expiresAt: {
      label: ({ t }) => t('input.announcementEnd'),
      value: (at: string, { formatDateTime }) => at && formatDateTime(at),
    },
  }),
  ...fieldsAt(['admin.loginSettings.update:'], {
    emailDomains: {
      label: ({ settings }) => settings.login('domains'),
      value: (domains: string[]) => domains.join('\n'),
    },
    requireApproval: {
      label: ({ settings }) => settings.login('approval'),
      value: (required: boolean, { settings }) =>
        settings.login(required ? 'approvalRequired' : 'approvalSkipped'),
    },
    emailGuide: { label: ({ settings }) => settings.login('guide') },
  }),
  ...fieldsAt(['admin.ssoSettings.update:', 'admin.ssoSettings.check:settings.'], {
    issuer: { label: ({ settings }) => settings.sso('issuer'), value: urlText },
    clientId: { label: ({ settings }) => settings.sso('clientId') },
    trustEmail: {
      label: ({ settings }) => settings.sso('trustEmail'),
      value: (trusted: boolean, { settings }) =>
        settings.sso(trusted ? 'trustAll' : 'trustVerified'),
    },
  }),
  ...fieldsAt(['admin.mailSettings.update:', 'admin.mailSettings.test:settings.'], {
    host: { label: ({ settings }) => settings.mail('host') },
    security: {
      label: ({ settings }) => settings.mail('security'),
      value: (security: keyof typeof securityLabels, { settings }) =>
        settings.mail(securityLabels[security]),
    },
    port: { label: ({ settings }) => settings.mail('port') },
    username: { label: ({ settings }) => settings.mail('username') },
    fromAddress: { label: ({ settings }) => settings.mail('fromAddress') },
    fromName: { label: ({ settings }) => settings.mail('fromName') },
  }),
  ...fieldsAt(['admin.mailTemplates.update:', 'admin.mailTemplates.preview:'], {
    kind: {
      label: ({ t }) => t('input.mailKind'),
      value: (kind: MailTemplate['kind'], { settings }) => settings.templates(`kind.${kind}.name`),
    },
    'ja.subject': { label: ({ settings }) => settings.templates('field.ja.subject') },
    'ja.text': { label: ({ settings }) => settings.templates('field.ja.text') },
    'en.subject': { label: ({ settings }) => settings.templates('field.en.subject') },
    'en.text': { label: ({ settings }) => settings.templates('field.en.text') },
  }),
  ...fieldsAt(
    ['admin.semanticSearchSettings.update:', 'admin.semanticSearchSettings.check:settings.'],
    {
      url: { label: ({ settings }) => settings.semantic('url'), value: urlText },
      model: { label: ({ settings }) => settings.semantic('model') },
      revision: { label: ({ settings }) => settings.semantic('revision') },
      minSimilarity: { label: ({ settings }) => settings.semantic('minSimilarity') },
    },
  ),
  ...fieldsAt(['admin.usageRecords.update:'], {
    keepSearchWords: {
      label: ({ settings }) => settings.records('words'),
      value: (kept: boolean, { settings }) => settings.records(kept ? 'wordsKept' : 'wordsNotKept'),
    },
    retentionDays: {
      label: ({ settings }) => settings.records('period'),
      value: (days: 90 | 365 | 1095 | null, { settings }) =>
        settings.records(days === null ? 'unlimited' : `periods.${days}`),
    },
  }),
};

/** 入力の項目の名前と、値の見せ方。値の形は、API が依頼を受けたときに確かめている */
const FIELDS: Record<string, Field> = {
  ...SETTINGS,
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
    value: (mode: 'live' | 'source' | null, { editorMode }) => mode && editorMode(`mode.${mode}`),
  },
  locale: {
    label: ({ t }) => t('input.locale'),
    value: (locale: Locale | null) => locale && localeNames[locale],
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
  isBase(path) || keyIn((key) => HIDDEN_INPUT.has(key), operation, path) !== undefined;
/** 見せ方を決めた項目か */
export const isKnown = (operation: Operation, path: string) =>
  isHidden(operation, path) || fieldKey(operation, path) !== undefined;

/** 入力を、項目の場所と値に分ける。並びの中の項目は、同じ場所として並べる。並びの並び（検索の言い換えの組）は、分けずに 1 つの値にする */
function leaves(value: unknown, path = ''): [path: string, value: unknown][] {
  if (value === null || typeof value !== 'object') return [[path, value]];
  if (Array.isArray(value)) {
    return value.some((item) => typeof item === 'object' && !Array.isArray(item))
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
  /** 長い文章の、いまの文章からの差分。全文（value）の代わりに出す */
  lines?: DiffLine[];
}

function shownValue(key: string | undefined, value: unknown, words: RequestWords): string {
  const shown =
    FIELDS[key ?? '']?.value?.(value as never, words) ??
    (typeof value === 'string'
      ? value
      : Array.isArray(value)
        ? value.join(words.t('separator'))
        : value !== null && JSON.stringify(value));
  return shown || words.t('none');
}

/** 依頼の対象と内容。変更する項目には、いまの値か差分を添え、変わらない項目はそう書く。知らない項目があれば、隠さず、名前と値をそのまま出す */
export function requestRows(
  operation: Operation,
  { target, current, diffs }: Pick<OperationRequestReview, 'target' | 'current' | 'diffs'>,
  input: unknown,
  words: RequestWords,
): RequestRow[] {
  const { t } = words;
  const rows: RequestRow[] = target.map(({ field, value, detail, image, page }) => ({
    label: t(`target.${field}`),
    value:
      value === null
        ? t(
            RELATED_NOTES.has(field)
              ? 'hiddenNote'
              : // ID だけがあるのは、選んだまま、削除されたか公開範囲が変わったもの
                field === 'startHere' && detail !== null
                ? 'hiddenStartHere'
                : 'none',
          )
        : (TARGET_VALUES[field]?.(value as never, words) ?? words.displayTitle(value)),
    detail,
    image,
    href: page,
  }));
  const now = new Map(leaves(current ?? {}));
  const values = new Map(leaves(input));
  for (const [path, value] of target.length === 0 ? values : []) {
    const key = keyIn((one) => Object.hasOwn(TARGETS, one), operation, path);
    const field = key && TARGETS[key];
    if (field) {
      const shown = TARGET_VALUES[field]?.(value as never, words) ?? String(value);
      rows.push({ label: t(`target.${field}`), value: shown });
    }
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
    const label = FIELDS[key ?? '']?.label(words) ?? path;
    const lines = diffs?.[path];
    if (lines) {
      const same = lines.every(({ op }) => op === 'equal');
      rows.push(same ? { label, value: t('unchanged') } : { label, value: String(value), lines });
      continue;
    }
    const before = now.get(path);
    let shown = shownValue(key, value, words);
    let was = before === undefined ? undefined : shownValue(key, before, words);
    // つなぐ先が同じでも、URL の書き方が変われば別の設定になる（SSO の発行者は文字のまま比べる）。違いが見えるよう、書いたまま並べる
    const isUrl = FIELDS[key ?? '']?.value === urlText;
    if (isUrl && was === shown && value !== before) [shown, was] = [String(value), String(before)];
    rows.push({
      label,
      value: shown,
      ...(was !== undefined && {
        detail: was === shown ? t('unchanged') : t('current', { value: was }),
      }),
    });
  }
  return rows;
}
