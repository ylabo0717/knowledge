import type { Locale } from './locale.js';
import {
  type MailTemplateKind,
  type MailTemplates,
  type MailText,
  renderMail,
} from './mail-template.js';
import { notificationMail } from './notification.js';
import { LOGIN_CODE_LIFETIME_MS } from './session.js';
import { linkFromMail } from './usage.js';
import { weeklyMail } from './weekly-mail.js';

/** 見本に使う、実在しない人とノート */
const samples = {
  ja: {
    actorName: '佐藤 花子',
    noteTitle: '開発環境の作り方',
    otherTitle: '困ったときの調べ方',
    comment: '手順 3 がうまくいきません。\n設定ファイルの場所を教えてください。',
    excerpt: '初めて開発に参加する人が、手元で動かせるようにするまでの手順です。',
    sentence: 'くわしくは「開発環境の作り方」を参照してください。',
  },
  en: {
    actorName: 'Alex Smith',
    noteTitle: 'Setting up your environment',
    otherTitle: 'Troubleshooting guide',
    comment: 'Step 3 fails for me.\nWhere is the config file?',
    excerpt: 'How to get the project running on your machine for the first time.',
    sentence: 'See “Setting up your environment” for details.',
  },
};

/** 見本の値で作ったメール。値は、本当に送るときと同じ関数で作る */
export function mailPreview(
  kind: MailTemplateKind,
  locale: Locale,
  templates: MailTemplates,
  webOrigin: string,
): MailText {
  const { actorName, noteTitle, otherTitle, comment, excerpt, sentence } = samples[locale];
  const noteUrl = linkFromMail(`${webOrigin}/notes/example`);
  const settingsUrl = linkFromMail(`${webOrigin}/settings#notification-mails`);
  const base = { noteTitle, url: noteUrl, settingsUrl };
  const actor = { actorName, actorType: 'human' as const };
  switch (kind) {
    case 'login_code':
    case 'sso_link_code': {
      const values = { code: '123456', minutes: String(LOGIN_CODE_LIFETIME_MS / 60_000) };
      return renderMail(kind, locale, values, templates);
    }
    case 'approval_request':
      return renderMail(kind, locale, { email: 'hanako@example.com' }, templates);
    case 'login_disabled':
    case 'approved':
      return renderMail(kind, locale, {}, templates);
    case 'comment':
    case 'reply':
    case 'mention':
    case 'published':
      return notificationMail(
        { ...base, ...actor, kind, passage: null, quote: kind === 'published' ? excerpt : comment },
        locale,
        templates,
      );
    case 'shared':
    case 'invited':
      return notificationMail({ ...base, kind, actorName }, locale, templates);
    case 'link':
      return notificationMail(
        {
          ...base,
          ...actor,
          kind,
          noteTitle: otherTitle,
          links: [{ title: noteTitle, sentence }],
        },
        locale,
        templates,
      );
    case 'note_like':
      return notificationMail(
        { ...base, kind: 'like', comment: null, count: 3 },
        locale,
        templates,
      );
    case 'comment_like':
      return notificationMail({ ...base, kind: 'like', comment, count: 3 }, locale, templates);
    case 'weekly':
      return weeklyMail(
        {
          period: { from: '2026-01-05', to: '2026-01-11' },
          readers: 12,
          notes: [
            { title: noteTitle, readers: 9, url: noteUrl },
            { title: otherTitle, readers: 4, url: linkFromMail(`${webOrigin}/notes/example-2`) },
          ],
          myPageUrl: linkFromMail(`${webOrigin}/me`),
          settingsUrl,
        },
        locale,
        templates,
      );
  }
}
