// @vitest-environment jsdom

import { globSync, readFileSync } from 'node:fs';
import { Activity, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';

/** 送った要求。応答は、テストが answer を呼ぶまで返らない */
const api = vi.hoisted(() => ({
  sent: 0,
  answer: null as ((stored: unknown) => void) | null,
  lose: null as ((error: Error) => void) | null,
}));
const send = vi.hoisted(
  () => () =>
    new Promise((resolve, reject) => {
      api.sent += 1;
      api.answer = resolve;
      api.lose = reject;
    }),
);
vi.mock('../lib/api', () => ({
  API_PREFIX: '/api/v1',
  browserApi: {
    me: { update: send, tokens: { create: send, list: async () => ({ tokens: [] }) } },
    admin: { settings: { update: send }, webhooks: { create: send } },
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('./settings/avatar-form', () => ({ AvatarForm: () => null }));

import { SettingsForm } from './admin/settings/settings-form';
import { AddWebhook } from './admin/webhooks/add-webhook';
import { SecretNotices } from './admin/webhooks/secret-notices';
import { DisplayNameForm } from './settings/display-name-form';
import { ProfileForm } from './settings/profile-form';
import { IssueToken } from './settings/tokens/issue-token';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.sent = 0;
  api.answer = null;
  api.lose = null;
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** hidden なら、ほかのページへ移ったときと同じく、画面を隠して残す */
const show = (form: ReactNode, mode: 'visible' | 'hidden' = 'visible') =>
  act(async () =>
    root.render(
      <WithMessages>
        <Activity mode={mode}>{form}</Activity>
      </WithMessages>,
    ),
  );
const field = (name: string) => {
  const found = document.querySelector<HTMLInputElement>(`[name=${name}]`);
  if (found === null) throw new Error(`${name} の欄がない`);
  return found;
};
/** 人が打つのと同じく、値を替えて input を起こす */
const type = (name: string, value: string) =>
  act(async () => {
    const element = field(name);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set?.call(
      element,
      value,
    );
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
const save = (name: string) => act(async () => field(name).form?.requestSubmit());
const answer = (stored: unknown) => act(async () => api.answer?.(stored));
/** 応答だけが届かない */
const lose = () => act(async () => api.lose?.(new TypeError('Failed to fetch')));
const text = () => document.body.textContent;

const EDITED = '保存中に変更した内容は、まだ保存されていません。もう一度保存してください。';
const CHANGED = 'ほかの画面で変更されました。ページを再読み込みしてください。';

const introduction = { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null };
const settings = {
  timeZone: 'Asia/Tokyo',
  defaultEditorMode: 'live' as const,
  searchParaphrases: [],
  fileMaxMib: 100,
  uploadQuotaGib: null,
  showProfileEmail: false,
  linkCards: true,
  linkCardExcludedHosts: [],
};
const forms = [
  {
    name: '自己紹介',
    form: <ProfileForm me={{ id: 'u', displayName: '佐藤', introduction }} />,
    field: 'bio',
    sent: 'あ',
    stored: { introduction: { ...introduction, bio: 'あ' } },
    other: { introduction: { ...introduction, bio: 'ほか' } },
  },
  {
    name: '表示名',
    form: <ProfileForm me={{ id: 'u', displayName: '佐藤', introduction }} />,
    field: 'displayName',
    sent: 'あ',
    stored: { displayName: 'あ' },
    other: { displayName: 'ほか' },
  },
  {
    name: '全体設定',
    form: <SettingsForm initial={settings} zones={[]} />,
    field: 'searchParaphrases',
    sent: 'あ、い',
    stored: { ...settings, searchParaphrases: [['あ', 'い']] },
    other: { ...settings, searchParaphrases: [['ほか', 'い']] },
  },
];

describe.each(forms)('$name の保存', ({ form, field: name, sent, stored, other }) => {
  it('送ったまま変えていなければ、保存したと知らせる', async () => {
    await show(form);
    await type(name, sent);
    await save(name);
    await answer(stored);
    expect(text()).toContain('保存しました');
    expect(text()).not.toContain(EDITED);

    // 続けて書き換えたら、保存済みではない
    await type(name, `${sent}う`);
    expect(text()).not.toContain('保存しました');
  });

  it('応答を待つ間に書き足したら、保存したとは出さず、書き足した分がまだだと知らせる', async () => {
    await show(form);
    await type(name, sent);
    await save(name);
    await type(name, `${sent}う`);
    await answer(stored);
    expect(text()).not.toContain('保存しました');
    expect(text()).toContain(EDITED);
    expect(field(name).value).toBe(`${sent}う`);

    // まだ書いている間は知らせを残し、保存し直したら消す
    await type(name, `${sent}うえ`);
    expect(text()).toContain(EDITED);
    await save(name);
    expect(text()).not.toContain(EDITED);
  });

  it('送ったものと違う内容が返ったら、保存したとは出さず、書いた文字を残す', async () => {
    await show(form);
    await type(name, sent);
    await save(name);
    await answer(other);
    expect(text()).not.toContain('保存しました');
    expect(document.querySelector('[role=alert]')?.textContent).toBe(CHANGED);
    expect(field(name).value).toBe(sent);
  });

  it('応答を待つ間に離れて戻っても、書き足した文字と、まだ保存していないという知らせが残る', async () => {
    await show(form);
    await type(name, sent);
    await save(name);
    await type(name, `${sent}う`);
    await show(form, 'hidden');
    await answer(stored);
    await show(form);
    expect(field(name).value).toBe(`${sent}う`);
    expect(text()).toContain(EDITED);
  });

  it('応答が届かなければ、保存したとは出さず、書いた文字を残し、もう一度送れる', async () => {
    await show(form);
    await type(name, sent);
    await save(name);
    await lose();
    expect(text()).not.toContain('保存しました');
    expect(document.querySelector('[role=alert]')?.textContent).not.toBe('');
    expect(field(name).value).toBe(sent);

    await save(name);
    await answer(stored);
    expect(text()).toContain('保存しました');
    expect(document.querySelector('[role=alert]')).toBeNull();
  });
});

it('初回の表示名は、応答を待つ間に書き足したら、次の画面へ移らない', async () => {
  const onSaved = vi.fn();
  await show(
    <DisplayNameForm userId="u" initial="佐藤" submitLabel="はじめる" onSaved={onSaved} />,
  );
  await type('displayName', 'あ');
  await save('displayName');
  await type('displayName', 'あい');
  await answer({ displayName: 'あ' });
  expect(onSaved).not.toHaveBeenCalled();
  expect(text()).toContain(EDITED);

  await save('displayName');
  await answer({ displayName: 'あい' });
  expect(onSaved).toHaveBeenCalledOnce();
});

describe('足したら欄を空にするフォーム', () => {
  const cases = [
    {
      name: 'トークンの発行',
      form: <IssueToken admin={false} />,
      field: 'name',
      sent: '連携',
      next: '連携 2',
      stored: { name: '連携', secret: 'issued-secret' },
    },
    {
      name: '送り先の追加',
      form: <SecretNotices form={<AddWebhook />}>{null}</SecretNotices>,
      field: 'url',
      sent: 'https://example.com/a',
      next: 'https://example.com/b',
      stored: { webhook: { url: 'https://example.com/a' }, secret: 'webhook-secret' },
    },
  ];

  it.each(cases)('$name: 送ったままなら空にする', async ({ form, field: name, sent, stored }) => {
    await show(form);
    await type(name, sent);
    await save(name);
    await answer(stored);
    expect(text()).toContain(stored.secret);
    expect(field(name).value).toBe('');
  });

  it.each(cases)(
    '$name: 応答を待つ間に次を書き始めたら、消さない',
    async ({ form, field: name, sent, next, stored }) => {
      await show(form);
      await type(name, sent);
      await save(name);
      await type(name, next);
      await answer(stored);
      expect(text()).toContain(stored.secret);
      expect(field(name).value).toBe(next);
    },
  );
});

/**
 * 送る欄を足したら、応答を待つ間に書き足す・離れて戻る・応答が届かないときに、書いたものがどうなるかを決め、上の表に足す。
 * 送ると画面を移る、欄を閉じるなど振る舞いが違えば、その部品のテストで確かめる。どちらも済んだらここに足す
 */
const DECIDED = [
  // 上の表
  'app/admin/settings/settings-frame.tsx',
  'app/admin/webhooks/add-webhook.tsx',
  'app/settings/display-name-form.tsx',
  'app/settings/profile-form.tsx',
  'app/settings/tokens/issue-token.tsx',
  // 部品のテスト
  'app/books/book-form.tsx',
  'app/login/login-form.tsx',
  'app/me/download-notes.tsx', // 別の枠に送る。失敗しても選択を保ち、閉じたら捨てる
  'app/notes/[id]/comments.tsx',
  'app/notes/[id]/suggest-edit.tsx', // 送っている間は書かせない
  'app/notes/note-relations.tsx',
  'app/notes/note-review.tsx', // 送っている間は書かせない
  'app/notes/publish-dialog.tsx',
  'app/saved-searches.tsx',
  // 送らずにほかのページを開くか、渡された関数を呼ぶだけ
  'app/admin/open-note-form.tsx',
  'app/list-start.tsx',
  'app/notes/note-editor.tsx', // 本文の Mod-Enter は、公開の確認を開くだけ
  'app/notes/relation-form.tsx',
  'components/ui/textarea.tsx',
];

it('送る欄のある部品はすべて、応答を待つ間の振る舞いを決めてある', () => {
  const cwd = `${import.meta.dirname}/..`;
  const forms = globSync('{app,components}/**/*.tsx', { cwd })
    .filter((file) => !file.endsWith('.test.tsx'))
    .filter((file) => readFileSync(`${cwd}/${file}`, 'utf8').includes('onSubmit='));
  expect(forms.sort()).toEqual(DECIDED.toSorted());
});
