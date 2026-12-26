import { type Locale, locales } from '../domain/locale.js';
import { mailPreview } from '../domain/mail-preview.js';
import {
  MAIL_TEMPLATES,
  type MailTemplateKind,
  type MailTemplateProblem,
  type MailTemplates,
  type MailText,
  mailTemplateKinds,
  mailTemplateProblem,
  TEXT_ONLY_VARIABLES,
} from '../domain/mail-template.js';
import type { Viewer } from '../domain/note.js';
import type { Clock } from '../ports/index.js';
import { isAdmin } from './admin.js';
import { type MailTemplatesDeps, mailTemplates } from './current-mail-templates.js';

/** 言語ごとの件名と本文 */
export type MailTexts = Record<Locale, MailText>;

/** 管理画面で見る、メール 1 種類の文面 */
export interface MailTemplateView extends MailTexts {
  kind: MailTemplateKind;
  /** 初期の文面から変えてあるか */
  customized: boolean;
  /** 初期の文面 */
  defaults: MailTexts;
  /** 件名と本文で使える {{名前}} */
  subjectVariables: string[];
  textVariables: string[];
  /** 本文から消せない {{名前}} */
  requiredVariables: string[];
}

const viewOf = (kind: MailTemplateKind, templates: MailTemplates): MailTemplateView => {
  const { defaults, variables, required } = MAIL_TEMPLATES[kind];
  return {
    kind,
    ...defaults,
    ...templates[kind],
    customized: templates[kind] !== undefined,
    defaults,
    subjectVariables: variables.filter((name) => !TEXT_ONLY_VARIABLES.includes(name)),
    textVariables: [...variables],
    requiredVariables: [...required],
  };
};

/** すべての種類のメールの文面 */
export async function listMailTemplates(
  deps: MailTemplatesDeps,
  viewer: Viewer,
): Promise<MailTemplateView[] | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  const templates = await mailTemplates(deps);
  return mailTemplateKinds.map((kind) => viewOf(kind, templates));
}

const sameText = (a: MailText, b: MailText) => a.subject === b.subject && a.text === b.text;
const sameTexts = (a: MailTexts, b: MailTexts) => locales.every((l) => sameText(a[l], b[l]));

/** 文面の書き方の誤りと、その言語 */
export type LocatedMailTemplateProblem = MailTemplateProblem & { locale: Locale };

function problemIn(kind: MailTemplateKind, texts: MailTexts): LocatedMailTemplateProblem | null {
  for (const locale of locales) {
    const problem = mailTemplateProblem(kind, texts[locale]);
    if (problem !== null) return { ...problem, locale };
  }
  return null;
}

/** templates の kind の文面を texts に替える。初期の文面と同じ言語は残さず、初期の文面をあとで直したときに、直したものを使う */
function withTexts(templates: MailTemplates, kind: MailTemplateKind, texts: MailTexts) {
  const { [kind]: _, ...others } = templates;
  const changed = locales.filter((l) => !sameText(texts[l], MAIL_TEMPLATES[kind].defaults[l]));
  if (changed.length === 0) return others;
  return { ...others, [kind]: Object.fromEntries(changed.map((l) => [l, texts[l]])) };
}

/** changed は、base を見たあとにほかの管理者が変えていて、何も変えなかったこと。current はいまの文面 */
export type MailTemplateUpdateResult =
  | { kind: 'saved'; view: MailTemplateView }
  | { kind: 'changed'; current: MailTemplateView }
  | { kind: 'invalid'; problem: LocatedMailTemplateProblem }
  | { kind: 'forbidden' };

/** メール 1 種類の文面を next に変える。base は変える人が見ていた文面で、ほかの設定と同じく、いまの文面と照合する */
export async function updateMailTemplate(
  deps: MailTemplatesDeps & { clock: Clock },
  viewer: Viewer,
  kind: MailTemplateKind,
  next: MailTexts,
  base: MailTexts,
): Promise<MailTemplateUpdateResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const problem = problemIn(kind, next);
  if (problem !== null) return { kind: 'invalid', problem };
  for (;;) {
    const stored = await deps.settingGroups.get('mailTemplates');
    const current = viewOf(kind, stored ?? {});
    if (sameTexts(current, next)) return { kind: 'saved', view: current };
    if (!sameTexts(current, base)) return { kind: 'changed', current };
    const templates = withTexts(stored ?? {}, kind, next);
    const { ja, en } = next;
    const updated = await deps.settingGroups.update('mailTemplates', templates, stored, {
      actorId: viewer.userId,
      action: 'settings.mail_template_changed',
      targetId: null,
      detail: JSON.stringify({ kind, ja, en }),
      at: deps.clock.now(),
    });
    if (updated) return { kind: 'saved', view: viewOf(kind, templates) };
    // 読んでから書くまでの間に、どれかの種類の文面が変わった。この種類が変わっていなければ、書き直せる
  }
}

export type MailTemplatePreviewResult =
  | { kind: 'done'; mail: MailTexts }
  | { kind: 'invalid'; problem: LocatedMailTemplateProblem }
  | { kind: 'forbidden' };

/** 書いた文面で送るとどう見えるかを、保存せずに、見本の値で確かめる */
export function previewMailTemplate(
  { webOrigin }: { webOrigin: string },
  viewer: Viewer,
  kind: MailTemplateKind,
  texts: MailTexts,
): MailTemplatePreviewResult {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const problem = problemIn(kind, texts);
  if (problem !== null) return { kind: 'invalid', problem };
  const preview = (locale: Locale) => mailPreview(kind, locale, { [kind]: texts }, webOrigin);
  return { kind: 'done', mail: { ja: preview('ja'), en: preview('en') } };
}
