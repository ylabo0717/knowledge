import { describe, expect, it } from 'vitest';
import { locales } from './locale.js';
import { mailPreview } from './mail-preview.js';
import {
  MAIL_TEMPLATES,
  type MailTemplates,
  mailTemplateKinds,
  mailTemplateProblem,
  renderMail,
} from './mail-template.js';

const values = {
  actor: 'ボブさん',
  note: '「手順」',
  quote: '> 古いです',
  url: 'https://knowledge.example.com/notes/n-1',
  settingsUrl: 'https://knowledge.example.com/settings',
};
const changed = (subject: string, text: string): MailTemplates => ({
  comment: { ja: { subject, text } },
});

describe('メールの文面', () => {
  it('変えた文面があれば使い、変えていない言語は初期の文面のまま', () => {
    const templates = changed('コメント: {{note}}', '{{ actor }}から。\n{{url}}');
    expect(renderMail('comment', 'ja', values, templates)).toEqual({
      subject: 'コメント: 「手順」',
      text: 'ボブさんから。\nhttps://knowledge.example.com/notes/n-1\n',
    });
    expect(renderMail('comment', 'en', values, templates).subject).toBe(
      '[Knowledge] ボブさん commented on 「手順」',
    );
  });

  it('値の中の {{…}} は文面として扱わず、そのまま書く', () => {
    const note = '「{{url}} の使い方」';
    const mail = renderMail(
      'comment',
      'ja',
      { ...values, note },
      changed('{{note}}', '{{note}} {{url}}'),
    );
    expect(mail.subject).toBe(note);
    expect(mail.text).toBe(`${note} ${values.url}\n`);
  });

  it('件名は、値に改行があっても 1 行にする', () => {
    const mail = renderMail('comment', 'ja', { ...values, note: '「1\r\n2」' }, {});
    expect(mail.subject).toBe('[Knowledge] ボブさんが「1 2」にコメントしました');
  });

  it('値が空の {{名前}} だけの行は、次の空行と一緒に消す', () => {
    const text = 'はじめ\n\n{{quote}}\n\n{{url}}';
    const mail = (quote: string) =>
      renderMail('comment', 'ja', { ...values, quote }, changed('件名', text)).text;
    expect(mail('> 引用')).toBe(`はじめ\n\n> 引用\n\n${values.url}\n`);
    expect(mail('')).toBe(`はじめ\n\n${values.url}\n`);
  });

  it('かっこの中で改行した {{名前}} も、確かめたとおりに値を入れる', () => {
    const text = 'コード: {{\ncode\n}}';
    expect(mailTemplateProblem('login_code', { subject: '件名', text })).toBeNull();
    const templates = { login_code: { ja: { subject: '件名', text } } };
    expect(renderMail('login_code', 'ja', { code: '123456' }, templates).text).toBe(
      'コード: 123456\n',
    );
  });

  // 空白を取り合う正規表現で確かめると、空白の数の 3 乗の手間がかかり、このテストは終わらない
  it('閉じないかっこのあとに長い空白が続いても、本文の上限まで確かめられる', () => {
    const text = `{{${' '.repeat(9_900)}{`;
    expect(mailTemplateProblem('approved', { subject: '件名', text })).toBeNull();
    expect(
      renderMail('approved', 'ja', {}, { approved: { ja: { subject: '件名', text } } }).text,
    ).toBe(`${text}\n`);
  });

  it.each([
    ['知らない名前', '{{note}}', '{{nota}} {{url}}', 'unknown_variable', 'nota'],
    ['日本語の名前', '{{ノート}}', '{{url}}', 'unknown_variable', 'ノート'],
    ['件名に使えない名前', '{{quote}}', '{{url}}', 'text_only_variable', 'quote'],
    ['要る名前がない', '{{note}}', '{{note}}', 'missing_variable', 'url'],
  ])('%s は断る', (_, subject, text, reason, name) => {
    expect(mailTemplateProblem('comment', { subject, text })).toEqual({ reason, name });
  });

  it('ログインコードは本文に要り、のぞき見で漏れないよう件名には使えない', () => {
    const { subject, text } = MAIL_TEMPLATES.login_code.defaults.ja;
    expect(mailTemplateProblem('login_code', { subject, text: 'ログインしてください' })).toEqual({
      reason: 'missing_variable',
      name: 'code',
    });
    expect(mailTemplateProblem('login_code', { subject: '{{code}}', text })).toEqual({
      reason: 'text_only_variable',
      name: 'code',
    });
  });

  describe.each(mailTemplateKinds)('%s', (kind) => {
    it.each(locales)('初期の文面（%s）は決まりに合い、見本の値ですべて埋まる', (locale) => {
      expect(mailTemplateProblem(kind, MAIL_TEMPLATES[kind].defaults[locale])).toBeNull();
      const mail = mailPreview(kind, locale, {}, 'https://knowledge.example.com');
      // 受信箱でどのサービスのメールか分かり、振り分けにも使えるように、どの種類にも付ける
      expect(mail.subject).toMatch(/^\[Knowledge\] \S/);
      expect(mail.text).not.toContain('[Knowledge]');
      expect(`${mail.subject}\n${mail.text}`).not.toMatch(/[{}]|undefined/);
    });

    it('使える名前は、どれも送るときに値が入る', () => {
      const { variables, defaults } = MAIL_TEMPLATES[kind];
      const text = variables.map((name) => `{{${name}}}`).join('\n');
      const { ja } = { ja: { subject: defaults.ja.subject, text } };
      const mail = mailPreview(kind, 'ja', { [kind]: { ja } }, 'https://knowledge.example.com');
      expect(mail.text).not.toMatch(/[{}]/);
    });
  });
});
