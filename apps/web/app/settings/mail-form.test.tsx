// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

const api = vi.hoisted(() => ({ sent: [] as unknown[], fail: false }));
vi.mock('../../lib/api', () => ({
  browserApi: {
    me: {
      update: async (input: unknown) => {
        api.sent.push(input);
        if (api.fail) throw new Error('届かない');
        return {};
      },
    },
  },
}));

import { MailForm } from './mail-form';

let root: Root;
const like = () => document.querySelector<HTMLElement>('[role=switch][aria-labelledby=mail-like]');
const press = () => act(async () => like()?.click());

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.assign(api, { sent: [], fail: false });
  root = createRoot(document.body);
  await act(async () =>
    root.render(
      <WithMessages>
        <MailForm
          initial={{
            published: 'all',
            comment: true,
            reply: true,
            mention: true,
            shared: true,
            invited: true,
            like: true,
            link: true,
            weekly: true,
          }}
        />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const published = () =>
  document.querySelector<HTMLElement>('[role=combobox][aria-labelledby~=mail-published]');

/** 新しいノートの受け取り方の一覧を開いて label を選ぶ */
async function choose(label: string) {
  await act(async () => published()?.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (o) => o.textContent === label,
  );
  await act(async () => option?.click());
}

it('新しいノートは、すべて・フォロー中・受け取らないから選び、その場で保存する', async () => {
  expect(published()?.textContent).toBe('すべて');
  await choose('フォロー中');
  expect(api.sent).toEqual([{ notificationMails: { published: 'following' } }]);
  expect(published()?.textContent).toBe('フォロー中');
  api.fail = true;
  await choose('受け取らない');
  expect(published()?.textContent).toBe('フォロー中');
  expect(document.querySelector('[role=alert]')?.textContent).toBe(
    '保存できませんでした。もう一度試してください。',
  );
});

it('受け取る通知の種類を、コメント・返信・メンション・読める人への指定・共同編集者への追加・いいね・リンク・週次のお知らせの順に並べる', () => {
  const names = [...document.querySelectorAll('[role=switch]')].map(
    (s) => document.getElementById(s.getAttribute('aria-labelledby') ?? '')?.textContent,
  );
  expect(names).toEqual([
    '自分のノートへのコメント',
    '自分のコメントへの返信',
    '自分へのメンション',
    '読める人への指定',
    '共同編集者への追加',
    '自分のノートやコメントへのいいね',
    '自分のノートへのリンク',
    '週次のお知らせ（月曜の朝）',
  ]);
});

it('切り替えると、その種類だけをその場で保存する', async () => {
  await press();
  expect(api.sent).toEqual([{ notificationMails: { like: false } }]);
  expect(like()?.getAttribute('aria-checked')).toBe('false');
  const shown = [...document.querySelectorAll('li')].filter((row) =>
    row.textContent?.includes('保存しました'),
  );
  expect(shown.map((row) => row.querySelector('p')?.textContent)).toEqual([
    '自分のノートやコメントへのいいね',
  ]);
});

it('保存できなければ、切り替える前に戻して知らせる', async () => {
  api.fail = true;
  await press();
  expect(like()?.getAttribute('aria-checked')).toBe('true');
  expect(document.body.textContent).not.toContain('保存しました');
  expect(document.querySelector('[role=alert]')?.textContent).toBe(
    '保存できませんでした。もう一度試してください。',
  );
});
