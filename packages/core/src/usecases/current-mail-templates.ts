import type { MailTemplates } from '../domain/mail-template.js';
import type { SettingGroupRepository } from '../ports/index.js';

/** メールの文面を読むのに要るもの */
export interface MailTemplatesDeps {
  settingGroups: SettingGroupRepository;
}

/** 管理画面で変えた文面。変えていなければ空で、初期の文面を使う */
export const mailTemplates = async ({ settingGroups }: MailTemplatesDeps): Promise<MailTemplates> =>
  (await settingGroups.get('mailTemplates')) ?? {};
