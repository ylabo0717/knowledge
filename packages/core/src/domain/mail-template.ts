import type { Locale } from './locale.js';

/** 件名と本文（平文） */
export interface MailText {
  subject: string;
  text: string;
}

/**
 * メールの文面 1 種類。文面の中の {{名前}} は、送るときに値へ置き換える。
 * 値には、名前や題のほかに、引用やノートの一覧のように、いくつもの行になるものもある
 */
interface MailTemplate {
  /** 使える名前 */
  variables: readonly string[];
  /** 本文に必ず要る名前。なければメールの用をなさない（コードのないログインコードのメールなど） */
  required: readonly string[];
  /** 初期の文面 */
  defaults: Record<Locale, MailText>;
}

/** 件名に使えない名前。いくつもの行になるか長いものと、通知の欄でのぞき見されると困るもの（コード） */
export const TEXT_ONLY_VARIABLES: readonly string[] = [
  'code',
  'quote',
  'notes',
  'url',
  'settingsUrl',
];

/** メールの件名の先頭に付ける印。受信箱でどのサービスのメールか分かり、振り分けにも使える。初期の文面では文面の一部なので、管理画面で消せる（確認のメールは変えられないので、いつも付く） */
export const SUBJECT_TAG = '[Knowledge]';

const signature = {
  ja: [
    '',
    '-- ',
    'このメールは送信専用です。',
    'メール通知が不要な方は、こちらで設定を変更できます: {{settingsUrl}}',
  ],
  en: [
    '',
    '-- ',
    "This address can't receive replies.",
    "Don't want these emails? Change your settings here: {{settingsUrl}}",
  ],
};

/** 通知のメールの初期の文面。1 行目に印を除いた件名と同じことを書き、引用、ノートの URL、署名（メールの止め方）を続ける */
const notification = (names: readonly string[], subjects: Record<Locale, string>): MailTemplate => {
  const text = (subject: string, open: string, end: readonly string[]) =>
    [subject, '', ...(names.includes('quote') ? ['{{quote}}', ''] : []), open, ...end].join('\n');
  return {
    variables: [...names, 'url', 'settingsUrl'],
    required: ['url'],
    defaults: {
      ja: {
        subject: `${SUBJECT_TAG} ${subjects.ja}`,
        text: text(`${subjects.ja}。`, 'ノートを開く: {{url}}', signature.ja),
      },
      en: {
        subject: `${SUBJECT_TAG} ${subjects.en}`,
        text: text(`${subjects.en}.`, 'Open the note: {{url}}', signature.en),
      },
    },
  };
};

/** 送るメールの種類と、その初期の文面 */
export const MAIL_TEMPLATES = {
  // コードは本文にだけ書く（通知の欄に件名が出ても、のぞき見でコードが漏れないように）
  login_code: {
    variables: ['code', 'minutes'],
    required: ['code'],
    defaults: {
      ja: {
        subject: `${SUBJECT_TAG} ログインコード`,
        text: [
          'ログインコードは {{code}} です。',
          '',
          'ログインを始めたブラウザーの画面に入力してください。{{minutes}} 分間有効です。',
          '',
          'このメールに心当たりがない場合は、何もせずに削除してください。誰かがあなたのメールアドレスを入力した可能性がありますが、このコードがなければログインできません。',
        ].join('\n'),
      },
      en: {
        subject: `${SUBJECT_TAG} Login code`,
        text: [
          'Your login code is {{code}}.',
          '',
          "Enter it in the browser where you started logging in. It's valid for {{minutes}} minutes.",
          '',
          "If you didn't request this email, you can ignore and delete it. Someone may have entered your email address, but they can't log in without this code.",
        ].join('\n'),
      },
    },
  },
  sso_link_code: {
    variables: ['code', 'minutes'],
    required: ['code'],
    defaults: {
      ja: {
        subject: `${SUBJECT_TAG} SSO のアカウントとの連携の確認コード`,
        text: [
          '確認コードは {{code}} です。',
          '',
          'SSO のアカウントを、あなたのアカウントと連携しようとしている人がいます。あなた自身の操作であれば、SSO でログインしたブラウザーの画面にコードを入力してください。{{minutes}} 分間有効です。',
          '',
          'SSO でログインしていない場合は、このコードを誰にも教えず、管理者に知らせてください。コードを渡すと、ほかの人があなたのアカウントにログインできるようになります。',
        ].join('\n'),
      },
      en: {
        subject: `${SUBJECT_TAG} Verification code to link your SSO account`,
        text: [
          'Your verification code is {{code}}.',
          '',
          "Someone is linking an SSO account to your account. If it's you, enter the code in the browser where you logged in with SSO. It's valid for {{minutes}} minutes.",
          '',
          "If you didn't log in with SSO, don't share this code with anyone, and tell an admin. Anyone who has it could log in to your account.",
        ].join('\n'),
      },
    },
  },
  login_disabled: {
    variables: [],
    required: [],
    defaults: {
      ja: {
        subject: `${SUBJECT_TAG} ログインコード`,
        text: [
          'このメールアドレスか、「+」以降だけが違うメールアドレスのアカウントが無効になっているため、ログインできません。有効にするには、管理者にお問い合わせください。',
          '',
          'このメールに心当たりがない場合は、何もせずに削除してください。',
        ].join('\n'),
      },
      en: {
        subject: `${SUBJECT_TAG} Login code`,
        text: [
          "You can't log in because the account for this email address, or for one that differs only after a plus sign, is disabled. To enable it, contact an admin.",
          '',
          "If you didn't request this email, you can ignore and delete it.",
        ].join('\n'),
      },
    },
  },
  approval_request: {
    variables: ['email'],
    required: ['email'],
    defaults: {
      ja: {
        subject: `${SUBJECT_TAG} ログインの承認待ちの人がいます`,
        text: [
          '{{email}} から初めてのログインがありました。承認されるまでログインできません。',
          '',
          '管理画面のユーザーの一覧で「承認」を押すと、ログインできるようになります。心当たりのないアドレスやメーリングリストのアドレスは、承認しないでください。',
        ].join('\n'),
      },
      en: {
        subject: `${SUBJECT_TAG} Someone is waiting for login approval`,
        text: [
          "Someone tried to log in for the first time with {{email}}. They can't log in until they're approved.",
          '',
          "To let them log in, select “Approve” in the user list on the admin page. Don't approve addresses you don't recognize or mailing list addresses.",
        ].join('\n'),
      },
    },
  },
  approved: {
    variables: [],
    required: [],
    defaults: {
      ja: {
        subject: `${SUBJECT_TAG} ログインできるようになりました`,
        text: '管理者がログインを承認しました。ログイン画面でもう一度メールアドレスを入力し、ログインしてください。',
      },
      en: {
        subject: `${SUBJECT_TAG} You can now log in`,
        text: 'An admin approved your account. Enter your email address again on the login page to log in.',
      },
    },
  },
  published: notification(['actor', 'note', 'quote'], {
    ja: '{{actor}}が{{note}}を公開しました',
    en: '{{actor}} published {{note}}',
  }),
  comment: notification(['actor', 'note', 'quote'], {
    ja: '{{actor}}が{{note}}にコメントしました',
    en: '{{actor}} commented on {{note}}',
  }),
  reply: notification(['actor', 'note', 'quote'], {
    ja: '{{actor}}が{{note}}であなたのコメントに返信しました',
    en: '{{actor}} replied to your comment on {{note}}',
  }),
  mention: notification(['actor', 'note', 'quote'], {
    ja: '{{actor}}が{{note}}であなたにメンションしました',
    en: '{{actor}} mentioned you in {{note}}',
  }),
  shared: notification(['actor', 'note'], {
    ja: '{{actor}}が{{note}}を読める人にあなたを指定しました',
    en: '{{actor}} gave you access to {{note}}',
  }),
  invited: notification(['actor', 'note'], {
    ja: '{{actor}}があなたを{{note}}の共同編集者に追加しました',
    en: '{{actor}} added you as a co-editor of {{note}}',
  }),
  link: notification(['actor', 'note', 'linked', 'quote'], {
    ja: '{{actor}}が{{note}}から、あなたのノート{{linked}}にリンクしました',
    en: '{{actor}} linked to {{linked}} from {{note}}',
  }),
  // いいねは、だれが押したかを見せないので、した人の名前は使えない
  note_like: notification(['note', 'likes'], {
    ja: 'あなたのノート{{note}}にいいねが{{likes}}付きました',
    en: 'Your note {{note}} got {{likes}}',
  }),
  comment_like: notification(['note', 'likes', 'quote'], {
    ja: '{{note}}へのあなたのコメントにいいねが{{likes}}付きました',
    en: 'Your comment on {{note}} got {{likes}}',
  }),
  weekly: {
    variables: ['readers', 'from', 'to', 'notes', 'url', 'settingsUrl'],
    required: ['url'],
    defaults: {
      ja: {
        subject: `${SUBJECT_TAG} 先週、あなたのノートは {{readers}}に読まれました`,
        text: [
          '先週（{{from}}〜{{to}}）、あなたのノートは {{readers}}に読まれました。',
          '',
          '{{notes}}',
          '',
          'マイページを開く: {{url}}',
          ...signature.ja,
        ].join('\n'),
      },
      en: {
        subject: `${SUBJECT_TAG} {{readers}} read your notes last week`,
        text: [
          '{{readers}} read your notes last week ({{from}} – {{to}}).',
          '',
          '{{notes}}',
          '',
          'Open My page: {{url}}',
          ...signature.en,
        ].join('\n'),
      },
    },
  },
} as const satisfies Record<string, MailTemplate>;

export type MailTemplateKind = keyof typeof MAIL_TEMPLATES;
export const mailTemplateKinds = Object.keys(MAIL_TEMPLATES) as MailTemplateKind[];

/** 管理画面で変えた文面。変えていない種類と言語は入らない */
export type MailTemplates = {
  [K in MailTemplateKind]?: { [L in Locale]?: MailText };
};

/** 名前の前後の空白は、使うときに除く（ここで空白も数えると、長い空白で手間が跳ね上がる） */
const VARIABLE = /\{\{([^{}]*)\}\}/g;

/** 空白・改行・制御文字をまとめて 1 行にする。件名と、本文に入れるノートの題に使う（題の改行で、案内に見える文を足せないように） */
export const toMailLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim();

/** 文面の {{名前}} を値に替える。値の中の {{…}} は替えない（ノートの題などに書いてあっても、文面として扱わない） */
export function renderMail(
  kind: MailTemplateKind,
  locale: Locale,
  values: Record<string, string>,
  templates: MailTemplates,
): MailText {
  const { subject, text } = templates[kind]?.[locale] ?? MAIL_TEMPLATES[kind].defaults[locale];
  const fill = (written: string) =>
    written.replace(VARIABLE, (found, name: string) => values[name.trim()] ?? found);
  const lines = text.split('\n');
  const isEmptied = (line = '') => line.trim() !== '' && fill(line).trim() === '';
  // 値が空の {{名前}} だけの行は、次の空行と一緒に消す（引く文のない通知に、空行が続かないように）
  const kept = lines.filter(
    (line, i) => !isEmptied(line) && !(line.trim() === '' && isEmptied(lines[i - 1])),
  );
  return {
    // 名前や題に改行があっても、件名は 1 行にする
    subject: toMailLine(fill(subject)),
    text: `${fill(kept.join('\n'))}\n`,
  };
}

/** 文面の書き方の誤り。name は、知らない名前か、足りない名前か、件名に使えない名前 */
export interface MailTemplateProblem {
  reason: 'unknown_variable' | 'missing_variable' | 'text_only_variable';
  name: string;
}

/** 管理者が書いた文面を確かめる。使えれば null */
export function mailTemplateProblem(
  kind: MailTemplateKind,
  { subject, text }: MailText,
): MailTemplateProblem | null {
  const { variables, required }: MailTemplate = MAIL_TEMPLATES[kind];
  const namesIn = (written: string) =>
    [...written.matchAll(VARIABLE)].map(([, name = '']) => name.trim());
  const unknown = [...namesIn(subject), ...namesIn(text)].find((name) => !variables.includes(name));
  if (unknown !== undefined) return { reason: 'unknown_variable', name: unknown };
  const misplaced = namesIn(subject).find((name) => TEXT_ONLY_VARIABLES.includes(name));
  if (misplaced !== undefined) return { reason: 'text_only_variable', name: misplaced };
  const missing = required.find((name) => !namesIn(text).includes(name));
  return missing === undefined ? null : { reason: 'missing_variable', name: missing };
}
